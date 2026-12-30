/**
 * 四渠道推送通知（Bark / ntfy / Telegram Bot / 飞书群机器人）。
 *
 * 配置按用户存 D1 的 chat_notify_channel 表，前端「新消息提醒」弹窗里各自绑定。
 * 新消息时推给相关成员（发送者不推、静音成员不推）各自绑定的渠道。
 * 防刷：同一接收者 + 同一会话 + 同一发送者 60 秒内只推一条（isolate 内存合并，
 * 跨 isolate 可能多推一条，可接受）。失败只记日志，不影响发消息。
 * 锁屏可见的通知不带正文，与浏览器推送口径一致。
 */

import { db, now, clampStr } from './chat-core';

export const NOTIFY_CHANNELS = ['bark', 'ntfy', 'telegram', 'feishu'];
export const NOTIFY_FIELDS = {
	bark: ['key', 'server'],
	ntfy: ['topic', 'server', 'token'],
	telegram: ['botToken', 'chatId'],
	feishu: ['webhookUrl', 'secret']
};
const REQUIRED = {
	bark: ['key'],
	ntfy: ['topic'],
	telegram: ['botToken', 'chatId'],
	feishu: ['webhookUrl']
};
const MERGE_MS = 60_000;
const lastSent = new Map();

export const isComplete = (channel, config) =>
	Boolean(config) && (REQUIRED[channel] || []).every(f => String(config[f] || '').trim());

export function maskSecret(v) {
	const s = String(v || '');
	if (!s) return '';
	return s.length <= 4 ? '••••' : '••••' + s.slice(-4);
}

export async function notifyRows(c, userId) {
	const rows = await db.all(c,
		'SELECT channel, config, enabled FROM chat_notify_channel WHERE user_id = ?', userId);
	return rows.map(r => {
		let config = {};
		try { config = JSON.parse(r.config || '{}'); } catch { config = {}; }
		return { channel: r.channel, config, enabled: Number(r.enabled) };
	});
}

export async function notifyPublicState(c, userId) {
	const rows = await notifyRows(c, userId);
	const out = {};
	for (const ch of NOTIFY_CHANNELS) {
		const r = rows.find(x => x.channel === ch);
		const masked = {};
		for (const f of NOTIFY_FIELDS[ch]) masked[f] = r ? maskSecret(r.config[f]) : '';
		out[ch] = {
			enabled: r ? r.enabled === 1 : false,
			bound: r ? isComplete(ch, r.config) : false,
			config: masked
		};
	}
	return out;
}

export async function saveNotifyChannel(c, userId, channel, incoming, enabled, clear) {
	const existing = (await notifyRows(c, userId)).find(r => r.channel === channel);
	const config = { ...(existing ? existing.config : {}) };
	if (clear) {
		for (const f of NOTIFY_FIELDS[channel]) config[f] = '';
	} else {
		for (const f of NOTIFY_FIELDS[channel]) {
			const v = clampStr(incoming && incoming[f], 500);
			if (v) config[f] = v; // 留空 = 不改已存的钥匙
		}
	}
	await db.run(c, `INSERT INTO chat_notify_channel (user_id, channel, config, enabled, updated_at)
		VALUES (?,?,?,?,?)
		ON CONFLICT(user_id, channel) DO UPDATE SET config = excluded.config,
			enabled = excluded.enabled, updated_at = excluded.updated_at`,
		userId, channel, JSON.stringify(config), enabled ? 1 : 0, now());
	return config;
}

async function post(url, opts) {
	const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(5000) });
	const text = await res.text().catch(() => '');
	if (!res.ok) throw new Error(`HTTP ${res.status} ${text.slice(0, 160)}`);
	return text;
}

const SENDERS = {
	async bark(cfg, title, body) {
		const server = (cfg.server || 'https://api.day.app').replace(/\/+$/, '');
		await post(`${server}/${encodeURIComponent(cfg.key)}/${encodeURIComponent(title)}/${encodeURIComponent(body)}`,
			{ method: 'POST' });
	},
	async ntfy(cfg, title, body) {
		const server = (cfg.server || 'https://ntfy.sh').replace(/\/+$/, '');
		const headers = { Title: title };
		if (cfg.token) headers.Authorization = `Bearer ${cfg.token}`;
		await post(`${server}/${encodeURIComponent(cfg.topic)}`, { method: 'POST', headers, body });
	},
	async telegram(cfg, title, body) {
		await post(`https://api.telegram.org/bot${cfg.botToken}/sendMessage`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ chat_id: cfg.chatId, text: `${title}\n${body}` })
		});
	},
	async feishu(cfg, title, body) {
		const payload = { msg_type: 'text', content: { text: `${title}\n${body}` } };
		if (cfg.secret) {
			const timestamp = Math.floor(Date.now() / 1000);
			const key = await crypto.subtle.importKey('raw',
				new TextEncoder().encode(`${timestamp}\n${cfg.secret}`),
				{ name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
			const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(''));
			payload.timestamp = String(timestamp);
			payload.sign = btoa(String.fromCharCode(...new Uint8Array(sig)));
		}
		const text = await post(cfg.webhookUrl, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(payload)
		});
		try {
			const j = JSON.parse(text);
			if (j && typeof j.code === 'number' && j.code !== 0) throw new Error(`feishu code=${j.code} ${j.msg || ''}`);
		} catch (e) {
			if (e.message.startsWith('feishu code=')) throw e;
		}
	}
};

/** 发一条到单个渠道，返回 {ok, message?}，永不抛错 */
export async function sendNotifyOne(channel, config, title, body) {
	try {
		if (!SENDERS[channel] || !isComplete(channel, config)) return { ok: false, message: '未配置完整' };
		await SENDERS[channel](config, String(title).slice(0, 80), String(body).slice(0, 300));
		return { ok: true };
	} catch (e) {
		console.warn(`[notify:${channel}]`, e.message);
		return { ok: false, message: e.message };
	}
}

function mergeOk(key) {
	const t = Date.now();
	if (t - (lastSent.get(key) || 0) < MERGE_MS) return false;
	lastSent.set(key, t);
	if (lastSent.size > 1000) for (const [k, v] of lastSent) if (t - v >= MERGE_MS) lastSent.delete(k);
	return true;
}

/**
 * 新消息推送：相关成员各自绑定的渠道。
 * 在 chat-api.js 发消息处与 pushToUsers 并列调用，waitUntil 里跑。
 */
export async function dispatchChannelNotify(c, conv, msg, senderId) {
	try {
		const members = await db.all(c, `SELECT user_id FROM chat_member
			WHERE conv_id = ? AND status = 'active' AND user_id <> ? AND muted = 0`,
			conv.id, senderId);
		if (!members.length) return;
		const title = conv.type === 'dm' ? `💬 ${msg.senderName}` : `💬 ${conv.name || '聊天组'}`;
		const body = conv.type === 'dm' ? '给你发了一条消息' : `${msg.senderName} 发了新消息`;
		const jobs = [];
		for (const m of members) {
			const rows = (await notifyRows(c, m.user_id))
				.filter(r => r.enabled === 1 && isComplete(r.channel, r.config));
			if (!rows.length) continue;
			if (!mergeOk(`${m.user_id}|${conv.id}|${senderId}`)) continue;
			for (const r of rows) jobs.push(sendNotifyOne(r.channel, r.config, title, body));
		}
		await Promise.allSettled(jobs);
	} catch (e) {
		console.warn('[notify]', e.message);
	}
}

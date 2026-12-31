import {useSettingStore} from "@/store/setting.js";
import { installSession, loadSession } from '@/site/session.js'
import { useEmailStore } from '@/store/email.js'
import { loginUserInfo } from '@/request/my.js'
import router from "@/router";
import {websiteConfig} from "@/request/setting.js";
import i18n from "@/i18n/index.js";

export async function init() {
    document.title = '\u200B'

    const settingStore = useSettingStore();

    if (!settingStore.lang) {
        let lang = navigator.language.split('-')[0]
        lang = lang === 'zh' ? lang : 'en'
        settingStore.lang = lang
    }

    i18n.global.locale.value = settingStore.lang

    const [setting, user] = await Promise.all([websiteConfig(), loadSession()]);
    if (user && setting.loginDomain === 1 && !setting.domainList.length) {
        // An expired Authorization header may have hidden the shared user's domains.
        setting.domainList = (await websiteConfig()).domainList;
    }
    settingStore.settings = setting;
    settingStore.domainList = setting.domainList;
    document.title = setting.title;
    if (user) await initUser(user);
    else installSession(router, null);
}

export async function initUser(user) {
    const identity = user || await loginUserInfo()
    installSession(router, identity)
    await useEmailStore().loadFolders().catch(error => console.error(error))
}

import {useUserStore} from "@/store/user.js";
import {useSettingStore} from "@/store/setting.js";
import {useAccountStore} from "@/store/account.js";
import {useEmailStore} from '@/store/email.js'
import {loginUserInfo} from "@/request/my.js";
import {permsToRouter} from "@/perm/perm.js";
import router from "@/router";
import {websiteConfig} from "@/request/setting.js";
import i18n from "@/i18n/index.js";

export async function init() {
    document.title = '\u200B'

    const settingStore = useSettingStore();

    // 定制：登录 cookie（Domain=.crazychaos.top）也能鉴权，无 localStorage token 时也尝试拉用户信息
    if (!settingStore.lang) {
        let lang = navigator.language.split('-')[0]
        lang = lang === 'zh' ? lang : 'en'
        settingStore.lang = lang
    }

    i18n.global.locale.value = settingStore.lang

    const [setting] = await Promise.all([
        websiteConfig(),
        initUser().catch(error => console.error(error))
    ])
    settingStore.settings = setting
    settingStore.domainList = setting.domainList
    document.title = setting.title
}

export async function initUser() {
    const emailStore = useEmailStore()
    const accountStore = useAccountStore()
    emailStore.folders = []
    emailStore.foldersLoaded = false
    const [user] = await Promise.all([
        loginUserInfo(),
        emailStore.loadFolders().catch(error => console.error(error))
    ])
    accountStore.currentAccountId = user.account.accountId
    accountStore.currentAccount = user.account
    useUserStore().user = user
    for (const route of permsToRouter(user.permKeys)) {
        router.addRoute('layout', route)
    }
}

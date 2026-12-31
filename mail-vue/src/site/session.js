import { useAccountStore } from '@/store/account.js'
import { useUserStore } from '@/store/user.js'
import { useEmailStore } from '@/store/email.js'
import { useSendStore } from '@/store/send.js'
import { useAllEmailStore } from '@/store/all-email.js'
import { loginUserInfo } from '@/request/my.js'
import { permsToRouter } from '@/perm/perm.js'

let removeRoutes = []

// Only an identity returned by loginUserInfo can install mail routes.
export function installSession(router, user) {
    removeRoutes.forEach(remove => remove())
    removeRoutes = []
    const emails = useEmailStore()
    if (!user || emails.sessionUserId !== user.userId) {
        emails.clearDetails()
        emails.$reset()
        useSendStore().$reset()
        useAllEmailStore().$reset()
    }
    if (!user) {
        useAccountStore().$reset()
        useUserStore().$reset()
        return
    }
    emails.sessionUserId = user.userId
    useAccountStore().currentAccountId = user.account.accountId
    useAccountStore().currentAccount = user.account
    useUserStore().user = user
    removeRoutes = permsToRouter(user.permKeys).map(route => router.addRoute('layout', route))
}

// The Worker prefers the Authorization header over the shared login cookie.
export async function loadSession() {
    const token = localStorage.getItem('token');
    try {
        return await loginUserInfo(true);
    } catch (error) {
        const expired = error?.code === 401 || error?.response?.status === 401;
        if (!expired || !token || localStorage.getItem('token') !== token) return null;
        localStorage.removeItem('token');
        return loginUserInfo(true).catch(() => null);
    }
}

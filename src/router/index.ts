import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router'
import { useAuthStore } from '../stores/auth'
import { i18n } from '../i18n'
import { canAccess, firstAccessiblePath, getPageAccess } from './access'

/**
 * 受权限管控页面在路由上只写「组件 + 标题 + 路径」，
 * meta.perm / meta.requiresAdmin 由 access.ts 的权限表自动注入（见下方 withAccess）。
 * 这样权限码只在 access.ts 里出现一次，不会出现路由和 Tab/菜单不同步的问题。
 */
function withAccess(route: RouteRecordRaw): RouteRecordRaw {
  const access = getPageAccess(route.path)
  if (!access) return route
  return {
    ...route,
    meta: {
      ...route.meta,
      ...(access.level === 'perm' && access.perm ? { perm: access.perm } : {}),
      ...(access.level === 'admin' ? { requiresAdmin: true } : {}),
    },
  }
}

const routes: RouteRecordRaw[] = [
  {
    path: '/login',
    name: 'Login',
    component: () => import('../views/Login.vue'),
    meta: { titleKey: 'auth.loginTitle', public: true },
  },
  {
    path: '/register',
    name: 'Register',
    component: () => import('../views/Register.vue'),
    meta: { titleKey: 'auth.registerTitle', public: true },
  },
  {
    path: '/change-password',
    name: 'ChangePassword',
    component: () => import('../views/ChangePassword.vue'),
    meta: { titleKey: 'auth.changePasswordTitle', public: true },
  },
  {
    path: '/',
    redirect: '/inventory',
  },
  withAccess({
    path: '/dashboard',
    name: 'Dashboard',
    component: () => import('../views/Dashboard.vue'),
    meta: { titleKey: 'nav.dashboard' },
  }),
  withAccess({
    path: '/orders',
    name: 'Orders',
    component: () => import('../views/Orders.vue'),
    meta: { titleKey: 'nav.orders' },
  }),
  withAccess({
    path: '/inventory',
    name: 'Inventory',
    component: () => import('../views/Inventory.vue'),
    meta: { titleKey: 'nav.inventory' },
  }),
  withAccess({
    path: '/sync',
    name: 'Sync',
    component: () => import('../views/Sync.vue'),
    meta: { titleKey: 'nav.sync' },
  }),
  withAccess({
    path: '/users',
    name: 'Users',
    component: () => import('../views/Users.vue'),
    meta: { titleKey: 'nav.users' },
  }),
  withAccess({
    path: '/permissions',
    name: 'Permissions',
    component: () => import('../views/Permissions.vue'),
    meta: { titleKey: 'nav.permissions' },
  }),
  withAccess({
    path: '/roles',
    name: 'Roles',
    component: () => import('../views/Roles.vue'),
    meta: { titleKey: 'nav.roles' },
  }),
  // 404 兜底：独立页面（不入 Tab、不进主布局），无任何页面权限的用户也会落到这里
  {
    path: '/:pathMatch(.*)*',
    name: 'NotFound',
    component: () => import('../views/NotFound.vue'),
    meta: { titleKey: 'notFound.title', public: true },
  },
]

const router = createRouter({
  history: createWebHistory(),
  routes,
})

/**
 * 全局前置守卫。
 *
 * 权限判定收敛为一条规则（不再按页面写 if/else）：
 *   1. 未登录 → 登录页
 *   2. 已登录访问登录/注册页 → 首页
 *   3. 404 页直接放行
 *   4. 其余按 access.ts 的声明判定：有权限放行，无权限 → 退到第一个有权限的页面
 *      （带上 deniedTab 标记驱动残留 Tab 清理）；一个页面权限都没有 → 404
 *
 * 新增页面只改 access.ts 一行，守卫本身不需要动。
 */
router.beforeEach(async (to, _from, next) => {
  const authStore = useAuthStore()
  const isPublic = to.meta?.public === true

  if (!isPublic && !authStore.isLoggedIn) {
    next({ name: 'Login', query: { redirect: to.fullPath } })
    return
  }
  if (isPublic && authStore.isLoggedIn && (to.name === 'Login' || to.name === 'Register')) {
    next('/')
    return
  }
  if (to.name === 'NotFound') {
    next()
    return
  }

  // 只对受管控页面拉取权限（旧缓存登录态可能缺 roles/permissions，补齐后再判定）
  const access = getPageAccess(to.path)
  if (access) {
    if (access.level === 'admin') {
      await authStore.ensureRoles()
    }
    await authStore.ensurePermissions()
  }

  const ctx = { isAdmin: authStore.isAdmin, hasPerm: authStore.hasPerm }
  if (canAccess(access, ctx)) {
    next()
    return
  }

  // 无权限：退到第一个有权限的页面，而不是逐个页面写跳转规则
  const fallback = firstAccessiblePath(ctx, to.path)
  if (fallback) {
    // deniedTab 标记驱动 App.vue 清理该无权限残留 Tab
    next({ path: fallback, query: { deniedTab: '1' } })
  } else {
    next({ name: 'NotFound' })
  }
})

// 页面标题随路由与语言同步（带 AllLink Data 后缀）
// 注：语言切换时标题更新由 App.vue 中的 locale watcher 触发，路由切换时由 afterEach 触发
function syncDocumentTitle() {
  const key = (router.currentRoute.value.meta?.titleKey as string) || ''
  document.title = key ? `${i18n.t(key)} · AllLink Data` : 'AllLink Data'
}

router.afterEach(() => syncDocumentTitle())

export default router

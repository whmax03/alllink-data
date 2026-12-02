/**
 * 页面访问权限的「单一数据源」。
 *
 * 以前权限码散落在三个地方各写一遍：
 *   - src/router/index.ts 的 meta.perm
 *   - src/App.vue 的 PERM_TAB_PATHS（Tab 清理）
 *   - src/App.vue 的 menuItems（侧边栏菜单）
 * 任何一处漏改，就会产生「路由能进但菜单没入口」或「Tab 没被清理」这类隐性 bug。
 *
 * 现在统一在这里声明「路径 → 权限策略」，路由守卫、Tab 清理、菜单全部从这里推导。
 * 新增一个受权限控制的页面，只需要在 PAGE_ACCESS 里加一行。
 */

export type AccessLevel = 'public' | 'admin' | 'perm'

export interface PageAccess {
  /** 页面路径（与路由 path 一致） */
  path: string
  /** 访问级别：public 免登录 / admin 仅管理员 / perm 需要权限码 */
  level: AccessLevel
  /** level=perm 时必填：所需权限码 */
  perm?: string
  /** 是否允许出现在「无权限时的兜底跳转」候选里（默认 true） */
  fallback?: boolean
}

/**
 * 受管控页面的权限表。
 * 顺序即「兜底优先级」：用户无权限时，跳到他第一个有权限的页面。
 */
export const PAGE_ACCESS: PageAccess[] = [
  { path: '/inventory', level: 'perm', perm: 'page:inventory' },
  { path: '/dashboard', level: 'perm', perm: 'page:dashboard' },
  { path: '/orders', level: 'perm', perm: 'page:orders' },
  { path: '/sync', level: 'perm', perm: 'page:sync' },
  { path: '/users', level: 'admin', perm: 'page:users' },
  { path: '/roles', level: 'admin' },
  { path: '/permissions', level: 'admin', perm: 'page:rbac' },
]

/** 路径 → 权限策略（O(1) 查表） */
const ACCESS_BY_PATH: Record<string, PageAccess> = PAGE_ACCESS.reduce(
  (acc, item) => {
    acc[item.path] = item
    return acc
  },
  {} as Record<string, PageAccess>,
)

/** 取某个路径的权限策略；未声明则返回 undefined（视为不限制） */
export function getPageAccess(path: string): PageAccess | undefined {
  return ACCESS_BY_PATH[path]
}

/** 权限判定所需的登录态能力（由 authStore 提供，这里只依赖最小接口，便于测试） */
export interface AccessContext {
  isAdmin: boolean
  hasPerm: (code: string) => boolean
}

/** 单页权限判定：这是全局唯一的「能不能进」规则 */
export function canAccess(page: PageAccess | undefined, ctx: AccessContext): boolean {
  if (!page) return true // 未声明的页面不做限制
  if (page.level === 'public') return true
  if (page.level === 'admin') return ctx.isAdmin
  return page.perm ? ctx.hasPerm(page.perm) : true
}

/**
 * 找当前用户第一个有权限的页面（用作无权限时的兜底落点）。
 * 全部无权限时返回 null → 由调用方跳 404。
 */
export function firstAccessiblePath(ctx: AccessContext, exclude?: string): string | null {
  const hit = PAGE_ACCESS.find(
    page => page.fallback !== false && page.path !== exclude && canAccess(page, ctx),
  )
  return hit ? hit.path : null
}

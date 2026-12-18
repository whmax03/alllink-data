import axios from 'axios'
import { ElMessage } from 'element-plus'
import router from '../router'
import { useAuthStore } from '../stores/auth'
import { i18n } from '../i18n'

/**
 * 参数序列化：数组参数输出为重复键（a=1&a=2），去掉 axios 默认的方括号后缀（a[]=1）。
 * FastAPI 的 List[str] Query 只认重复键形式，方括号形式会被后端静默忽略（筛选失效），
 * 表现就是「选了筛选条件但统计卡/列表数据不变」。
 * null/undefined 跳过；标量原样输出。
 */
function serializeParams(params: unknown): string {
  const sp = new URLSearchParams()
  for (const [key, value] of Object.entries((params ?? {}) as Record<string, unknown>)) {
    if (value === null || value === undefined) continue
    if (Array.isArray(value)) {
      for (const v of value) {
        if (v === null || v === undefined) continue
        sp.append(key, String(v))
      }
    } else {
      sp.append(key, String(value))
    }
  }
  return sp.toString()
}

/** 前端 API 请求封装 */
const api = axios.create({
  baseURL: '/api',
  timeout: 60000,
  paramsSerializer: { serialize: serializeParams },
})

// 请求拦截器：自动携带 token
api.interceptors.request.use((config) => {
  const token = localStorage.getItem('ALLLINK_TOKEN')
  if (token) {
    config.headers.Authorization = `Bearer ${token}`
  }
  return config
})

/**
 * 401 统一处理节流：并发请求同时 401 时，只提示/跳转一次
 * 后端约定：
 *   HTTP 401 + code 10001 → 未登录，请先登录
 *   HTTP 401 + code 10002 → 登录已过期 / Token 无效，请重新登录
 *   HTTP 200 + code 200  → 正常返回数据
 */
let handling401 = false
// 429 统一处理节流：并发请求被限流时，只提示一次并带上「多久后可重试」
let last429At = 0

function handleRateLimited(error: any) {
  const now = Date.now()
  if (now - last429At < 1500) return
  last429At = now
  const data = error.response?.data
  const retryAfter = error.response?.headers?.['retry-after']
  const seconds = retryAfter ? Number(retryAfter) : 0
  const base = data?.message || i18n.t('rateLimited.default')
  ElMessage.warning(seconds > 0 ? i18n.t('rateLimited.retryAfter').replace('{s}', String(seconds)) : base)
}

function handleUnauthorized(error: any) {
  const data = error.response?.data
  const code = data?.code as number | undefined
  const message =
    data?.message ||
    (code === 10001 ? i18n.t('auth401.notLogin') : i18n.t('auth401.expired'))

  // 清除本地登录态（store 与 localStorage 同步清理）
  useAuthStore().clearAuth()

  if (!handling401) {
    handling401 = true
    ElMessage.error(message)

    const current = router.currentRoute.value
    // 已在公开页（登录/注册/改密）时不重复跳转
    if (!current.meta?.public) {
      router.push({ path: '/login', query: { redirect: current.fullPath } })
    }

    // 跳转后重置标志，允许下一次会话周期再处理
    setTimeout(() => {
      handling401 = false
    }, 1000)
  }
}

// 响应拦截器：统一按返回 code 处理 401 场景
api.interceptors.response.use(
  (response) => {
    // HTTP 200 + code 200：正常返回数据，直接放行
    return response
  },
  (error) => {
    const isLoginRequest = (error.config?.url || '').includes('/auth/login')
    const isBlobRequest = error.config?.responseType === 'blob'
    // 429 限流（登录 / 注册 / 改密 / 导出 / 导入 等）：非导出请求统一提示一次；
    // 导出请求由页面自己解析 blob 里的 message，这里不重复弹
    if (error.response?.status === 429 && !isBlobRequest) {
      handleRateLimited(error)
    }
    if (error.response?.status === 401 && !isLoginRequest) {
      // 未登录(10001) / token 过期或无效(10002)：清登录态并跳转登录页
      handleUnauthorized(error)
    }
    // 登录接口自身的 401（密码错误等）交由登录页自行提示
    return Promise.reject(error)
  }
)

/** 认证相关 API */
export const authApi = {
  login: (data: { email: string; password: string }) =>
    api.post('/auth/login', data),
  register: (data: { name: string; email: string; password: string }) =>
    api.post('/auth/register', data),
  changePassword: (data: { email: string; old_password: string; new_password: string }) =>
    api.post('/auth/change-password', data),
}

/** 账号管理 API（admin 专用，后端有 admin 守卫） */
export const userApi = {
  list: (params?: { pageNo?: number; pageSize?: number; keyword?: string }) =>
    api.get('/users/', { params }),
  create: (data: { name: string; email: string; password: string }) =>
    api.post<{ code: number; message?: string; data?: { id: number; name: string; email: string; initial_password: string } }>('/users/', data),
  remove: (userId: number) =>
    api.delete(`/users/${userId}`),
  resetPassword: (userId: number, newPassword: string) =>
    api.put(`/users/${userId}/password`, { new_password: newPassword }),
  /** 修改姓名（admin 账号后端拒绝；同时写入姓名修改日志） */
  updateName: (userId: number, data: { name: string; operator?: string }) =>
    api.put(`/users/${userId}/name`, data),
  /** 姓名修改日志（修改前/修改后/操作人/操作时间） */
  nameLogs: (userId: number) =>
    api.get(`/users/${userId}/name-logs`),
}

/** 当前用户角色/权限（旧缓存登录态补 roles 兜底）+ 角色/权限管理页（admin） */
export const rbacApi = {
  myPermissions: () =>
    api.get('/rbac/me/permissions'),
  /** 角色列表（含各自权限码，分页；pageSize 大时等同全量） */
  roles: (params?: { pageNo?: number; pageSize?: number; keyword?: string }) =>
    api.get('/rbac/roles', { params }),
  /** 新建角色 */
  createRole: (data: { name: string; code: string; description?: string }) =>
    api.post('/rbac/roles', data),
  /** 更新角色（名称/简称/描述；admin 角色后端禁止修改） */
  updateRole: (roleId: number, data: { name: string; code: string; description?: string }) =>
    api.put(`/rbac/roles/${roleId}`, data),
  /** 删除角色（admin 角色后端禁止删除） */
  removeRole: (roleId: number) =>
    api.delete(`/rbac/roles/${roleId}`),
  /** 权限列表（可按 type 过滤：page/tab/platform/data） */
  permissions: (params?: { perm_type?: string }) =>
    api.get('/rbac/permissions', { params }),
  /** 给角色覆盖式分配权限（admin 角色后端拒绝） */
  assignPermissions: (data: { role_code: string; permission_codes: string[] }) =>
    api.put('/rbac/roles/permissions', data),
  /** 查询角色权限详情（权限管理页详情面板：角色信息 + 权限明细含 type） */
  rolePermissionDetail: (roleId: number) =>
    api.get(`/rbac/roles/${roleId}/permissions`),
  /** 查询角色绑定的账号列表（角色管理页点击绑定账号数弹窗） */
  roleUsers: (roleId: number) =>
    api.get(`/rbac/roles/${roleId}/users`),
  /** 给账号覆盖式分配角色（账号管理页） */
  assignUserRoles: (data: { user_id: number; role_codes: string[] }) =>
    api.put('/rbac/users/roles', data),
}

/** 同步相关 API */
export const syncApi = {
  orders: (params?: { startTime?: string; endTime?: string }) =>
    api.post('/sync/orders', params),
  products: () =>
    api.post('/sync/products'),
  inventory: () =>
    api.post('/sync/inventory'),
  finance: (params?: { startDate?: string; endDate?: string }) =>
    api.post('/sync/finance', params),
}

/** 库存可排序字段：stock_qty 可用库存 / inbound_at 入库时间 */
export type InventorySortField = 'stock_qty' | 'inbound_at'

/** 库存排序参数（后端按 sort_by 决定排序字段） */
export interface InventorySortParams {
  sort_by?: InventorySortField
  sort_order?: 'asc' | 'desc'
}

/** 查询相关 API */
export const queryApi = {
  dashboard: () =>
    api.get('/query/dashboard'),
  domesticInventory: (params: { pageSize: number; pageNo: number; sku?: string; stock_qty_min?: number; stock_qty_max?: number; remark?: string; platform?: string[]; warehouse_ids?: number[] } & InventorySortParams) =>
    api.get('/inventory/domestic', { params }),
  overseasInventory: (params: { pageSize: number; pageNo: number; sku?: string; stock_qty_min?: number; stock_qty_max?: number; owner?: string; remark?: string; warehouse_type?: string[]; platform?: string[]; country?: string[]; warehouse_ids?: number[] } & InventorySortParams) =>
    api.get('/inventory/overseas', { params }),
  /** 权限内仓库清单（后端按两级数据范围过滤） */
  warehouses: (whType?: 'domestic' | 'overseas') =>
    api.get('/inventory/warehouses', { params: whType ? { wh_type: whType } : {} }),
  /**
   * 导出库存（xlsx 二进制）。后端按仓校验 export:domestic / export:overseas 权限。
   * mode=all 全量（忽略筛选）/ filtered 按当前筛选条件
   */
  exportDomesticInventory: (params: InventoryExportParams) =>
    api.get('/inventory/export/domestic', { params, responseType: 'blob', timeout: 300000 }),
  exportOverseasInventory: (params: InventoryExportParams) =>
    api.get('/inventory/export/overseas', { params, responseType: 'blob', timeout: 300000 }),
  orders: (params: { page: number; pageSize: number }) =>
    api.get('/query/orders', { params }),
}

export interface InventoryExportParams extends InventorySortParams {
  mode: 'all' | 'filtered'
  sku?: string
  stock_qty_min?: number
  stock_qty_max?: number
  owner?: string
  remark?: string
  platform?: string[]
  country?: string[]
  warehouse_type?: string[]
  warehouse_ids?: number[]
}

/** 库存备注（手工维护；重新导入时按 仓库+SKU 相同自动保留） */
export const inventoryApi = {
  updateRemark: (inventoryId: number, remark: string) =>
    api.put('/inventory/remark', { inventory_id: inventoryId, remark }),
  /** 更新责任人（多人用 + 连接，清空传空串） */
  updateOwner: (inventoryId: number, owner: string) =>
    api.put('/inventory/owner', { inventory_id: inventoryId, owner }),
  /**
   * 单条库存的入库批次明细（详情弹窗用）。
   * 列表接口为了瘦身只带 raw_data.rows[0]，批次数据走这里单独取。
   * 返回 { inbound_at, rows: [{inbound_id, qty, inbound_time, days}], batchCount, totalQty }
   */
  detail: (inventoryId: number) =>
    api.get(`/inventory/detail/${inventoryId}`),
}

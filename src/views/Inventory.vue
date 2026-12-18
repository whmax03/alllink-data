<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, watch, computed, nextTick } from 'vue'
import { queryApi, inventoryApi, type InventoryExportParams } from '../api'
import dayjs from 'dayjs'
import { Box, Ship, Location, Refresh, RefreshLeft, Search, CopyDocument, EditPen, Download, SortDown, SortUp, Sort, ArrowDown, Check, Delete, Plus, User, Document, Coin, CircleClose } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import { i18n } from '../i18n'
import { useAuthStore } from '../stores/auth'
import PageHeader from '../components/PageHeader.vue'

const t = i18n.t
const authStore = useAuthStore()

const loading = ref(false)
const inventory = ref<any[]>([])
const activeTab = ref('domestic')
const searchSku = ref('')
/** 海外仓专属：责任人模糊搜索关键词 */
const searchOwner = ref('')
/** 海外仓专属：备注模糊搜索关键词 */
const searchRemark = ref('')
/** 可用库存数量区间搜索：整体一个输入框外观，内嵌两个无边框输入框（最小 ~ 最大），只有一个叉号一次清空 */
const searchStockQtyMin = ref('')
const searchStockQtyMax = ref('')
const currentPage = ref(1)
const pageSize = ref(20)
const total = ref(0)
const totalSkus = ref(0)
const totalStockCount = ref(0)
const warehouseCount = ref(0)

// 海外仓筛选条件（平台/国家/仓库类型均为多选，数组传参）
const selectedPlatform = ref<string[]>([])
const selectedCountry = ref<string[]>([])
const selectedWarehouseType = ref<string[]>([])

// 国内仓平台筛选条件（多选）
const selectedDomesticPlatform = ref<string[]>([])

// 覆盖仓库 tag 筛选：选中的仓库 id 集合（warehouse_ids 数组传参，两 Tab 各自独立选择）
const selectedWarehouseIds = ref<number[]>([])
// 覆盖仓库筛选面板是否展开（默认收起，避免占满搜索卡；选中数量仍在标题上可见）
const whFilterOpen = ref(false)

// ---------- 列头排序（服务端排序，对整个列表生效） ----------
// '' = 默认（后端按 id 倒序，最新导入在前）；desc = 从大到小 / 从晚到早；asc = 从小到大 / 从早到晚
// 注意：列表是分页的，前端排序只会排「当前页」，必须交给后端排序
type SortOrder = '' | 'desc' | 'asc'
/** 可排序字段：stock_qty 可用库存、inbound_at 入库时间 */
type SortField = 'stock_qty' | 'inbound_at'

// 同一时刻只允许一列生效（两列同时排序会互相冲突），sortBy 记录当前生效的列
const sortBy = ref<SortField | ''>('')
const sortOrder = ref<SortOrder>('')

/** 取某列的当前排序方向；非当前排序列返回 '' */
function orderOf(field: SortField): SortOrder {
  return sortBy.value === field ? sortOrder.value : ''
}

/**
 * 点击列头循环切换：默认 → 降序 → 升序 → 默认
 * 点另一列时从该列的「降序」开始，并把排序权切过去
 */
function toggleSort(field: SortField) {
  if (sortBy.value !== field) {
    sortBy.value = field
    sortOrder.value = 'desc'
  } else {
    sortOrder.value =
      sortOrder.value === '' ? 'desc' :
      sortOrder.value === 'desc' ? 'asc' : ''
    if (!sortOrder.value) sortBy.value = ''
  }
  currentPage.value = 1
  loadInventory()
}

/** 列头图标：降序 SortDown、升序 SortUp、未生效 Sort（中性） */
function sortIconOf(field: SortField) {
  const order = orderOf(field)
  if (order === 'desc') return SortDown
  if (order === 'asc') return SortUp
  return Sort
}

/** 列头 tooltip：说明当前状态与下一步点击的效果 */
function sortTipOf(field: SortField) {
  const order = orderOf(field)
  if (order === 'desc') return field === 'stock_qty' ? t('inventory.sortDescTip') : t('inventory.inboundSortDescTip')
  if (order === 'asc') return field === 'stock_qty' ? t('inventory.sortAscTip') : t('inventory.inboundSortAscTip')
  return field === 'stock_qty' ? t('inventory.sortDefaultTip') : t('inventory.inboundSortDefaultTip')
}

/** 排序参数：未排序时不传，让后端走默认顺序 */
const sortParams = computed<{ sort_by?: SortField; sort_order?: 'asc' | 'desc' }>(() =>
  sortBy.value && sortOrder.value
    ? { sort_by: sortBy.value, sort_order: sortOrder.value }
    : {}
)

/**
 * 用户是否对某平台持有任一子权限（platform:<平台>:<子> 形态）。
 * 只勾子权限（如 platform:亚马逊:中邮德国）而无平台级码的用户，平台下拉仍要能选中
 * 该平台进入其（后端已限定的）数据范围；未加载权限时先返回 true 防误隐藏（与 hasPerm 同口径）。
 */
function hasChildPerm(platform: string): boolean {
  if (authStore.isAdmin) return true
  const perms = authStore.user?.permissions
  if (!perms) return true
  return perms.some(code => code.startsWith(`platform:${platform}:`))
}

// 国内仓平台选项（平台级权限或任一子权限即显示；admin 恒全量）
// 两家公司各一套金蝶云账，平台编码即展示名：澳霖金蝶云 / 捷顺金蝶云
const domesticPlatformOptions = computed(() => [
  { label: '澳霖金蝶云', value: '澳霖金蝶云' },
  { label: '捷顺金蝶云', value: '捷顺金蝶云' },
].filter(opt => authStore.hasPerm(`platform:${opt.value}`) || hasChildPerm(opt.value)))

// 海外仓平台选项（平台级权限或任一子权限即显示；admin 恒全量）
// 派速捷德国已并回亚马逊平台，仓库类型里单独列出，不再是独立平台
const platformOptions = computed(() => [
  { label: '亚马逊', value: '亚马逊' },
  { label: 'eBay', value: 'eBay' },
  { label: 'Shopee & Lazada', value: 'Shopee' },
  { label: 'Tiktok', value: 'Tiktok' },
].filter(opt => authStore.hasPerm(`platform:${opt.value}`) || hasChildPerm(opt.value)))

// ---------- 国内仓/海外仓 Tab 权限显隐 ----------
// 各自按 tab:domestic / tab:overseas 权限码控制；两者皆无时保底显示国内仓（至少一个 Tab，页面结构可用）
const showDomesticTab = computed(() => authStore.hasPerm('tab:domestic') || !authStore.hasPerm('tab:overseas'))
const showOverseasTab = computed(() => authStore.hasPerm('tab:overseas'))

// 当前激活 Tab 无权限时自动切到可见 Tab（权限加载完成后触发；activeTab 变化由既有 watch 触发重载）
watch([showDomesticTab, showOverseasTab], () => {
  if (activeTab.value === 'domestic' && !showDomesticTab.value && showOverseasTab.value) {
    activeTab.value = 'overseas'
  } else if (activeTab.value === 'overseas' && !showOverseasTab.value && showDomesticTab.value) {
    activeTab.value = 'domestic'
  }
}, { immediate: true })

// 平台权限变化后：清掉已选中但已无权限的平台筛选（防残留查询参数；清空会触发既有 watch 重载）
watch(platformOptions, opts => {
  const vals = new Set(opts.map(o => o.value))
  selectedPlatform.value = selectedPlatform.value.filter(v => vals.has(v))
})
watch(domesticPlatformOptions, opts => {
  const vals = new Set(opts.map(o => o.value))
  selectedDomesticPlatform.value = selectedDomesticPlatform.value.filter(v => vals.has(v))
})

// 有国家维度子权限的海外平台（eBay / Shopee / Tiktok）；亚马逊用仓库类型、金蝶云两者皆无
const COUNTRY_PLATFORMS = ['eBay', 'Shopee', 'Tiktok']

// 各平台对应的国家映射
const countryMap: Record<string, { label: string; value: string; perm: string }[]> = {
  'eBay': [
    { label: '澳大利亚-AU', value: 'AU', perm: 'platform:eBay:澳大利亚-AU' },
    { label: '英国-UK', value: 'UK', perm: 'platform:eBay:英国-UK' },
  ],
  'Shopee': [
    { label: '菲律宾', value: '菲律宾', perm: 'platform:Shopee:菲律宾' },
    { label: '马来西亚', value: '马来西亚', perm: 'platform:Shopee:马来西亚' },
    { label: '泰国', value: '泰国', perm: 'platform:Shopee:泰国' },
    { label: '印尼', value: '印度尼西亚', perm: 'platform:Shopee:印尼' },
  ],
  'Tiktok': [
    { label: '马来西亚', value: '马来西亚', perm: 'platform:Tiktok:马来西亚' },
    { label: '泰国', value: '泰国', perm: 'platform:Tiktok:泰国' },
    { label: '印尼', value: '印度尼西亚', perm: 'platform:Tiktok:印尼' },
  ],
}

// 当前选中平台对应的国家列表（多选平台时取并集，按值去重；按子权限逐个过滤；
// admin/未加载天然全量，仅子权限时只显示勾了的国家）
const countryOptions = computed(() => {
  const plats = selectedPlatform.value.filter(p => COUNTRY_PLATFORMS.includes(p))
  const seen = new Set<string>()
  const opts: { label: string; value: string }[] = []
  for (const p of plats) {
    for (const opt of countryMap[p] || []) {
      if (seen.has(opt.value)) continue
      if (!authStore.hasPerm(opt.perm)) continue
      seen.add(opt.value)
      opts.push({ label: opt.label, value: opt.value })
    }
  }
  return opts
})

// 仓库类型选项（仅亚马逊平台使用；派速捷德国 已并回亚马逊，作为一个仓库类型出现）
// 按亚马逊子权限逐个过滤：admin/未加载（hasPerm 恒真）天然全量，其余只显示勾了的仓库
const warehouseTypeOptions = computed(() => {
  const all = [
    { label: '中邮英国', value: '中邮英国', perm: 'platform:亚马逊:中邮英国' },
    { label: '中邮德国', value: '中邮德国', perm: 'platform:亚马逊:中邮德国' },
    { label: 'VC海外仓德国站', value: 'VC海外仓德国站', perm: 'platform:亚马逊:VC海外仓德国站' },
    { label: '字米美国', value: '字米美国', perm: 'platform:亚马逊:字米美国' },
    // { label: 'FBA德国', value: 'FBA德国' },
    { label: '字米前置转运仓美国', value: '字米前置转运仓美国', perm: 'platform:亚马逊:字米前置转运仓美国' },
    // 用户口径「速派捷德国」；仓库类型字段实际存的是「派速捷德国」（历史编码归一）
    { label: '派速捷德国', value: '派速捷德国', perm: 'platform:亚马逊:速派捷德国' },
  ]
  return all.filter(opt => authStore.hasPerm(opt.perm))
})

// 子权限变化后：清掉已选中但已无权限的仓库类型/国家筛选（防残留查询参数；清空触发既有 watch 重载）
// 权限变化后清残留（多选数组：过滤掉不在新选项集合里的值）
watch(warehouseTypeOptions, opts => {
  const vals = new Set(opts.map(o => o.value))
  selectedWarehouseType.value = selectedWarehouseType.value.filter(v => vals.has(v))
})
watch(countryOptions, opts => {
  const vals = new Set(opts.map(o => o.value))
  selectedCountry.value = selectedCountry.value.filter(v => vals.has(v))
})

// 平台筛选多选后的显隐规则（与后端 IN 过滤语义保持一致）：
// - 仓库类型下拉：仅当选中的平台集合「只有亚马逊」时展示（纯亚马逊口径）；
//   混合多选（亚马逊+其他）时仓库类型无统一口径，不展示
// - 国家下拉：选中平台集合非空且全部属于「有国家维度的平台」时展示（并集选项）
const showWarehouseType = computed(() =>
  selectedPlatform.value.length === 1 && selectedPlatform.value[0] === '亚马逊')

const showCountry = computed(() =>
  selectedPlatform.value.length > 0
  && selectedPlatform.value.every(p => COUNTRY_PLATFORMS.includes(p)))

// eBay 专属列（库龄 / 库龄段内最大库龄）：海外仓 + 平台集合含 eBay 时展示（与导出口径一致，
// 混选时其他平台行没有该源表字段、显示 '-'）。数据取自行上被平铺的 raw_data。
const showEbayAge = computed(() => activeTab.value === 'overseas' && selectedPlatform.value.includes('eBay'))

// 中邮英国 / 中邮德国 专属：库龄列（平台集合含亚马逊时展示；其他仓库行该列为 '-'）。
// 中邮英国的 raw_data 是「反复上架快照」合并行，库龄分段（如 31-60）比首行天数更有代表性，
// 所以优先显示 库龄分段，回退 库龄；中邮德国源表没有库龄字段，只能显示 '-'。
// 派速捷德国 的库龄走下面的 showSpeedyAge（列名与取值口径不同），两者互斥。
const showPostAge = computed(() =>
  activeTab.value === 'overseas'
  && selectedPlatform.value.includes('亚马逊')
  // 多选：选中集合不含派速捷德国时展示中邮库龄列（含派速捷时其行数据口径不同，由专属列展示）
  && !selectedWarehouseType.value.includes('派速捷德国')
)

/** 中邮仓的库龄展示：库龄分段优先，回退库龄天数；都没有则 '-' */
function formatAge(row: any): string {
  const src = row?.raw_data || row || {}
  const bucket = Array.isArray(src.库龄分段) ? src.库龄分段.join('/') : src.库龄分段
  return String(row?.库龄 || bucket  || '') || '-'
}

// 派速捷德国专属：库龄列。raw_data 由读取器写入 库龄 / 库龄列表 / 最大库龄，
// 合并批次后取各批「最大库龄」（单批次时与 库龄 相同），单位是天。
// 该仓已并回亚马逊平台，所以按「亚马逊 + 只选了派速捷德国」区分；
// 多选含其他仓库时无法确定统一口径，不展示（避免和中邮仓的库龄列混淆）。
const showSpeedyAge = computed(() =>
  activeTab.value === 'overseas'
  && selectedPlatform.value.includes('亚马逊')
  && selectedWarehouseType.value.length === 1
  && selectedWarehouseType.value[0] === '派速捷德国'
)

/** 派速捷德国库龄：最大库龄优先（多批次取最旧），回退库龄；没有则 '-' */
function speedyAgeOf(row: any): string {
  const src = row?.raw_data || row || {}
  return String(src.库龄 ?? src.最大库龄 ?? '') || '-'
}

// 统计数据
const stats = computed(() => {
  return {
    totalSkus: totalSkus.value,
    totalStock: totalStockCount.value,
    warehouseCount: warehouseCount.value
  }
})

// ---------- 覆盖仓库 tag 筛选：搜索卡内直接展示权限内全部仓库 tag，点击选中/取消 ----------
// 权限内仓库清单（后端已按两级数据范围过滤：平台级放行 + 子权限仓库集）；
// 选中集合 selectedWarehouseIds 作为 warehouse_ids 数组参数传给查询/导出接口
const warehousesLoading = ref(false)
const warehousesList = ref<any[]>([])
// 两个 Tab 的仓库清单各自缓存一份（国内/海外 id 不同，切 Tab 不重复请求）
const warehousesCache: Record<string, any[]> = {}

async function loadWarehouses() {
  const tab = activeTab.value
  if (warehousesCache[tab]?.length) {
    warehousesList.value = warehousesCache[tab]
    return
  }
  warehousesLoading.value = true
  try {
    const { data } = await queryApi.warehouses(tab as 'domestic' | 'overseas')
    if (data.code === 200) {
      warehousesCache[tab] = data.data || []
      warehousesList.value = warehousesCache[tab]
    } else {
      ElMessage.error(data.message || t('inventory.loadFailed'))
    }
  } catch (e: any) {
    ElMessage.error(e.response?.data?.message || t('inventory.loadFailed'))
  } finally {
    warehousesLoading.value = false
  }
}

/** 当前 Tab 的平台选中集合（tag 面板联动显示用；国内仓/海外仓各自取对应多选） */
const activePlatformSet = computed<Set<string>>(() => {
  const plats = activeTab.value === 'domestic'
    ? selectedDomesticPlatform.value
    : selectedPlatform.value
  return new Set(plats)
})

/** 平台/仓库类型/国家筛选已选时可见的仓库：逐层收窄，未选平台时显示全部权限内仓库 */
const visibleWarehouses = computed(() => {
  const plats = activePlatformSet.value
  // 平台筛选：国内仓选「澳霖金蝶云」或海外仓选「亚马逊」
  let list = plats.size
    ? warehousesList.value.filter(wh => plats.has(wh.platform))
    : warehousesList.value

  // 海外仓：仅当「只有亚马逊」时联动仓库类型筛选项（与查询参数口径一致）
  if (activeTab.value === 'overseas' && showWarehouseType.value && selectedWarehouseType.value.length) {
    const types = new Set(selectedWarehouseType.value)
    list = list.filter(wh => types.has(wh.warehouse_type))
  }

  // 海外仓：选中平台均支持国家维度时联动国家筛选项
  if (activeTab.value === 'overseas' && showCountry.value && selectedCountry.value.length) {
    const countries = new Set(selectedCountry.value)
    list = list.filter(wh => countries.has(wh.country))
  }

  return list
})

/** 仓库 tag 按平台分组渲染（组内保持接口返回顺序；平台已选时联动收窄到所选平台） */
const warehouseGroups = computed(() => {
  const groups: { platform: string; items: any[] }[] = []
  const index: Record<string, number> = {}
  for (const wh of visibleWarehouses.value) {
    const plat = wh.platform || '-'
    if (!(plat in index)) {
      index[plat] = groups.length
      groups.push({ platform: plat, items: [] })
    }
    groups[index[plat]].items.push(wh)
  }
  return groups
})

/** 平台选择变化时：清掉不属于所选平台的仓库 tag 选中（防残留 id 与平台 AND 出空集） */
function pruneWarehouseSelection() {
  if (!selectedWarehouseIds.value.length) return
  const plats = activePlatformSet.value
  if (!plats.size) return
  const valid = new Set(visibleWarehouses.value.map(wh => wh.id))
  const next = selectedWarehouseIds.value.filter(id => valid.has(id))
  if (next.length !== selectedWarehouseIds.value.length) {
    selectedWarehouseIds.value = next
  }
}

/** tag 文案：优先仓库名（三段式含平台前缀，最完整），回退 warehouse_type / code */
function warehouseLabel(wh: any): string {
  return wh.name || wh.warehouse_type || wh.code || String(wh.id)
}

/** 点击 tag：选中/取消该仓库（切换后立即按新条件重查） */
function toggleWarehouseFilter(id: number) {
  const idx = selectedWarehouseIds.value.indexOf(id)
  if (idx >= 0) {
    selectedWarehouseIds.value.splice(idx, 1)
  } else {
    selectedWarehouseIds.value.push(id)
  }
  currentPage.value = 1
  loadInventory()
}

/** 平台组内是否已全选 */
function isGroupAllSelected(group: { items: any[] }): boolean {
  return group.items.length > 0 && group.items.every(wh => selectedWarehouseIds.value.includes(wh.id))
}

/** 平台组内是否部分选中 */
function isGroupPartialSelected(group: { items: any[] }): boolean {
  const selectedCount = group.items.filter(wh => selectedWarehouseIds.value.includes(wh.id)).length
  return selectedCount > 0 && selectedCount < group.items.length
}

/** 平台组全选/取消全选：未全选时补齐该组全部仓库，已全选时移除该组全部仓库 */
function toggleGroupWarehouseFilter(group: { items: any[] }) {
  const ids = group.items.map(wh => wh.id)
  const current = new Set(selectedWarehouseIds.value)
  if (ids.every(id => current.has(id))) {
    selectedWarehouseIds.value = selectedWarehouseIds.value.filter(id => !ids.includes(id))
  } else {
    ids.forEach(id => current.add(id))
    selectedWarehouseIds.value = Array.from(current)
  }
  currentPage.value = 1
  loadInventory()
}

/** 清空仓库 tag 筛选（清除按钮 / 重置按钮共用） */
function clearWarehouseFilter() {
  if (!selectedWarehouseIds.value.length) return
  selectedWarehouseIds.value = []
  currentPage.value = 1
  loadInventory()
}

async function loadInventory() {
  loading.value = true
  try {
    // 可用库存数量区间校验：最小 > 最大时提示并中止（清空一端不校验）
    const minNum = searchStockQtyMin.value === '' ? null : Number(searchStockQtyMin.value)
    const maxNum = searchStockQtyMax.value === '' ? null : Number(searchStockQtyMax.value)
    if (minNum !== null && maxNum !== null && minNum > maxNum) {
      ElMessage.warning(t('inventory.stockQtyRangeInvalid'))
      loading.value = false
      return
    }

    const params: any = {
      pageSize: pageSize.value,
      pageNo: currentPage.value,
      sku: searchSku.value || undefined,
      // 可用库存数量区间（仅支持数字；只填一端也行）
      stock_qty_min: minNum ?? undefined,
      stock_qty_max: maxNum ?? undefined,
      // 可用库存排序（服务端排序，整表生效；未选择时不传，后端默认最新导入在前）
      ...sortParams.value,
    }

    // 覆盖仓库 tag 筛选：两 Tab 通用（选中仓库 id 集合，IN 匹配）
    if (selectedWarehouseIds.value.length) {
      params.warehouse_ids = selectedWarehouseIds.value
    }

    let res;
    if (activeTab.value === 'domestic') {
      // 国内仓：支持平台多选筛选（澳霖金蝶云 / 捷顺金蝶云）
      if (selectedDomesticPlatform.value.length) {
        params.platform = selectedDomesticPlatform.value
      }
      if (searchRemark.value.trim()) {
        params.remark = searchRemark.value.trim()
      }
      res = await queryApi.domesticInventory(params)
    } else {
      // 海外仓：根据平台类型传递不同筛选参数
      // 所有平台都传 platform（多选数组）；仅纯亚马逊额外支持 warehouse_type；
      // 纯国家平台（eBay / Shopee / Tiktok）额外支持 country
      if (selectedPlatform.value.length) {
        params.platform = selectedPlatform.value
      }
      if (searchOwner.value.trim()) {
        params.owner = searchOwner.value.trim()
      }
      if (searchRemark.value.trim()) {
        params.remark = searchRemark.value.trim()
      }
      if (showWarehouseType.value && selectedWarehouseType.value.length) {
        // 仓库类型多选：数组逐项传参（axios 会拼成 warehouse_type=a&warehouse_type=b）
        params.warehouse_type = selectedWarehouseType.value
      }
      if (showCountry.value && selectedCountry.value.length) {
        params.country = selectedCountry.value
      }
      res = await queryApi.overseasInventory(params)
    }

    const { data } = res
    if (data.code === 200 || data.success) {
      inventory.value = data.data.list || []

      inventory.value.forEach(async item => {
        Object.assign(item, { ...item.raw_data })
      })

      // console.error('库存数据:', inventory.value)
      totalSkus.value = data.data.totalSkuNum || 0
      total.value = data.data.total || 0
      totalStockCount.value = data.data.totalStock || 0
      warehouseCount.value = data.data.warehouseCount || 0
    }
  } catch (e) {
    console.error('加载库存失败', e)
    // ElMessage.error(t('inventory.loadFailed'))
  } finally {
    loading.value = false
  }
}

function handleSearch() {
  currentPage.value = 1
  loadInventory()
}

/**
 * 可用库存数量区间输入：只允许数字与一个小数点（过滤非法字符），按字段写回
 * 最多一个小数点、最多 2 位小数
 */
function onStockQtyInput(val: string, which: 'min' | 'max') {
  let v = (val ?? '').replace(/[^\d.]/g, '')
  const first = v.indexOf('.')
  if (first !== -1) {
    v = v.slice(0, first + 1) + v.slice(first + 1).replace(/\./g, '')
  }
  if (v.includes('.')) {
    const [int, dec] = v.split('.')
    v = int + '.' + (dec || '').slice(0, 2)
  }
  if (which === 'min') searchStockQtyMin.value = v
  else searchStockQtyMax.value = v
}

/** 整体叉号：一次清空两个输入框并重新查询 */
function clearStockQty() {
  searchStockQtyMin.value = ''
  searchStockQtyMax.value = ''
  handleSearch()
}

// 重置：清空所有筛选条件后重新查询
function handleReset() {
  searchSku.value = ''
  searchOwner.value = ''
  searchRemark.value = ''
  searchStockQtyMin.value = ''
  searchStockQtyMax.value = ''
  selectedPlatform.value = []
  selectedCountry.value = []
  selectedWarehouseType.value = []
  selectedDomesticPlatform.value = []
  selectedWarehouseIds.value = []
  currentPage.value = 1
  loadInventory()
}

// ---------- 表头列拖拽排序 ----------
// 设计要点：
// 1. 列顺序按「国内仓 / 海外仓」分别持久化：两个 Tab 的列集合不同，共用一份顺序会互相污染；
// 2. 用 column-key 作为列标识而不是下标：部分列受 v-if 控制（跟踪号/单位/责任人/各平台库龄），
//    下标会随权限、平台、Tab 变化而错位，key 才是稳定的；
// 3. NO. 列固定第一，不可拖动、也不接受其他列放到它前面；
// 4. 本地只存 key 数组，加载时按「已存顺序 + 表头默认顺序」补齐，
//    这样以后新增列，老用户的本地顺序依然可用，新列落到它默认的位置。
const COLUMN_ORDER_STORAGE_PREFIX = 'ALLINK_INVENTORY_COLUMN_ORDER_'
// 序号列：永远第一，不可拖动
const PINNED_FIRST_COLUMN_KEY = 'no'

function columnOrderStorageKey(tab: string) {
  return `${COLUMN_ORDER_STORAGE_PREFIX}${tab}`
}

function loadSavedColumnOrder(tab: string): string[] {
  try {
    const raw = localStorage.getItem(columnOrderStorageKey(tab))
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === 'string') : []
  } catch {
    // 本地数据损坏时静默回退到默认顺序，不影响页面使用
    return []
  }
}

function saveColumnOrder(tab: string, order: string[]) {
  try {
    localStorage.setItem(columnOrderStorageKey(tab), JSON.stringify(order))
  } catch {
    /* localStorage 不可用（隐私模式/配额满）时仅当前会话生效 */
  }
}

// 列顺序由模板里 el-table-column 的渲染顺序决定（Element Plus 内部按列的 DOM 位置排序），
// 因此这里维护一个 orderedColumnKeys 响应式数组，模板用 v-for 按它渲染列；
// 不直接操作表格内部 store，避免依赖库的私有实现。
// 列 key 与模板上每个 el-table-column 的 key 一一对应。
const ALL_COLUMN_KEYS = [
  'sku', 'trackingNo', 'warehouse', 'platform',
  'productName', 'barcode', 'available', 'ebayAge', 'ebayAgeMax',
  'postAge', 'speedyAge', 'unit', 'owner', 'remark', 'importedAt', 'inboundAt',
] as const

// 当前 Tab 下实际可显示的列（受平台/权限控制），按默认顺序
const visibleColumnKeys = computed<string[]>(() => {
  const keys: string[] = []
  for (const key of ALL_COLUMN_KEYS) {
    if (key === 'trackingNo' && activeTab.value !== 'domestic') continue
    if (key === 'unit' && activeTab.value !== 'domestic') continue
    if (key === 'owner' && activeTab.value !== 'overseas') continue
    if (key === 'ebayAge' && !showEbayAge.value) continue
    if (key === 'ebayAgeMax' && !showEbayAge.value) continue
    if (key === 'postAge' && !showPostAge.value) continue
    if (key === 'speedyAge' && !showSpeedyAge.value) continue
    keys.push(key)
  }
  return keys
})

// 实际渲染顺序：本地保存的顺序为主，未保存过的列按默认位置归位
const orderedColumnKeys = ref<string[]>([])

const tableRef = ref<any>(null)

function resolveColumnOrder() {
  const cols = visibleColumnKeys.value
  const available = new Set(cols)
  const saved = loadSavedColumnOrder(activeTab.value).filter(k => available.has(k))

  if (!saved.length) {
    orderedColumnKeys.value = cols.slice()
    return
  }

  // 未保存过的新列（后续版本新增）按默认顺序归位，不甩到末尾，
  // 这样升级后新增列落在用户预期的位置，不必重新拖一遍。
  // 规则：插到「默认顺序中排在它前面、且在已保存序列里位置最后」的那列之后；
  // 前面没有已保存列就放最前。多列按默认顺序处理，彼此相对顺序不变。
  const isSaved = new Set(saved)
  const next = saved.slice()
  cols.forEach((key, idx) => {
    if (isSaved.has(key)) return
    let insertAt = 0
    for (let i = 0; i < idx; i++) {
      const pos = next.indexOf(cols[i])
      if (pos >= 0 && pos + 1 > insertAt) insertAt = pos + 1
    }
    next.splice(insertAt, 0, key)
  })
  orderedColumnKeys.value = next
}

watch(
  [visibleColumnKeys, activeTab],
  () => resolveColumnOrder(),
  { immediate: true },
)

function persistColumnOrder() {
  // NO. 列固定不参与排序，不写入本地
  saveColumnOrder(activeTab.value, orderedColumnKeys.value.slice())
}

// 拖动后立即持久化并让表头重新挂载可拖动标记
function commitColumnOrder(next: string[]) {
  orderedColumnKeys.value = next
  persistColumnOrder()
  nextTick(() => syncHeaderDraggableWhenReady())
}

// ---------- 原生 HTML5 拖拽（不引入第三方库） ----------
const dragFromKey = ref('')
const dragOverKey = ref('')

function onHeaderDragStart(key: string, e: DragEvent) {
  dragFromKey.value = key
  dragOverKey.value = ''
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'move'
    // Firefox 必须 setData 才会真正进入拖动状态
    e.dataTransfer.setData('text/plain', key)
  }
}

function onHeaderDragOver(key: string, e: DragEvent) {
  // NO. 列不接受放置
  if (!dragFromKey.value || key === PINNED_FIRST_COLUMN_KEY) return
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
  dragOverKey.value = key
}

function onHeaderDrop(key: string, e: DragEvent) {
  e.preventDefault()
  const fromKey = dragFromKey.value
  onHeaderDragEnd()
  if (!fromKey || fromKey === key || key === PINNED_FIRST_COLUMN_KEY) return

  const cols = orderedColumnKeys.value
  const fromIndex = cols.indexOf(fromKey)
  const toIndex = cols.indexOf(key)
  if (fromIndex < 0 || toIndex < 0) return

  const next = cols.slice()
  const [moved] = next.splice(fromIndex, 1)
  next.splice(toIndex, 0, moved)
  commitColumnOrder(next)
}

function onHeaderDragEnd() {
  dragFromKey.value = ''
  dragOverKey.value = ''
}

// 表头单元格 class 由 col-key-<key> 标记；拖拽事件在容器上做事件委托，
// 不依赖 Element Plus 内部 DOM 结构
function headerCellClass({ column }: any) {
  const key = column?.columnKey || ''
  const classes = ['premium-table-header']
  if (key) classes.push(`col-key-${key}`)
  classes.push(key === PINNED_FIRST_COLUMN_KEY ? 'col-pinned' : 'col-draggable')
  // 拖动经过的列高亮，提示松手后的落点
  if (dragOverKey.value && key === dragOverKey.value) classes.push('col-drop-target')
  return classes.join(' ')
}

// 表头容器上的事件委托：从命中的单元格反查列 key
function headerKeyFromEvent(e: Event): string {
  const cell = (e.target as HTMLElement | null)?.closest?.('[class*="col-key-"]') as HTMLElement | null
  if (!cell) return ''
  const matched = Array.from(cell.classList).find(c => c.startsWith('col-key-'))
  return matched ? matched.slice('col-key-'.length) : ''
}

function onHeaderAreaDragStart(e: DragEvent) {
  const key = headerKeyFromEvent(e)
  if (!key || key === PINNED_FIRST_COLUMN_KEY) {
    e.preventDefault()
    return
  }
  onHeaderDragStart(key, e)
}

function onHeaderAreaDragOver(e: DragEvent) {
  const key = headerKeyFromEvent(e)
  if (!key || key === PINNED_FIRST_COLUMN_KEY) return
  onHeaderDragOver(key, e)
}

function onHeaderAreaDrop(e: DragEvent) {
  const key = headerKeyFromEvent(e)
  if (!key) return
  onHeaderDrop(key, e)
}

// 原生 dragstart 只会在 draggable=true 的元素上触发，渲染后给可拖列补上这个属性。
// 返回是否同步成功：表头 DOM 还没渲染出来时返回 false，交给调用方重试。
function syncHeaderDraggable(): boolean {
  const target = headerWrapper()
  if (!target) return false
  const cells = target.querySelectorAll<HTMLElement>('.col-draggable')
  if (!cells.length) return false
  cells.forEach(cell => {
    cell.draggable = true
  })
  target.querySelectorAll<HTMLElement>('.col-pinned').forEach(cell => {
    cell.draggable = false
  })
  return true
}

// 首屏时表头 DOM 往往晚于 mount 一个以上的渲染周期才出现
// （el-table 内部还要等布局计算完），单纯 nextTick 一次可能落空，
// 落空后又没有后续触发点，就会出现「首次进入拖不动、切一次 Tab 才行」。
// 这里做有限次重试直到表头就绪：用 setTimeout 而非 rAF，避免后台标签页被节流。
function syncHeaderDraggableWhenReady(retries = 20) {
  if (syncHeaderDraggable()) return
  if (retries <= 0) return
  setTimeout(() => syncHeaderDraggableWhenReady(retries - 1), 16)
}

// 表头 DOM 会被 el-table 反复重建（切 Tab、切平台、列增减、布局重算），
// 而 draggable 是直接写在元素上的属性，元素一换就丢了。
// 用 MutationObserver 只盯表头容器（不盯整个表格，避免数据行渲染/滚动带来的无谓回调），
// 表头一重建就补一次，比逐个猜触发点可靠。
let headerObserver: MutationObserver | null = null
let syncScheduled = false

function scheduleSyncHeaderDraggable() {
  // 合并同一轮内的多次 DOM 变动
  if (syncScheduled) return
  syncScheduled = true
  nextTick(() => {
    syncScheduled = false
    syncHeaderDraggable()
  })
}

function headerWrapper(): HTMLElement | undefined {
  const root = tableRef.value?.$el as HTMLElement | undefined
  return root?.querySelector<HTMLElement>('.el-table__header-wrapper') ?? undefined
}

function startHeaderObserver() {
  const target = headerWrapper()
  if (!target || headerObserver) return
  headerObserver = new MutationObserver(() => scheduleSyncHeaderDraggable())
  headerObserver.observe(target, { childList: true, subtree: true })
}

// 表头重建的时机有两类：
// 1. 列顺序变化（拖动后）；
// 2. 列集合变化（切 Tab、切平台，某列出现或消失）——此时顺序数组内容可能恰好没变，
//    但 el-table 会重建表头 DOM，draggable 属性随之丢失，所以必须也监听列集合。
// immediate 触发时组件尚未挂载，tableRef 为 null，交给 WhenReady 的重试逻辑兜住。
watch(
  orderedColumnKeys,
  () => nextTick(() => syncHeaderDraggableWhenReady()),
  { immediate: true },
)
watch(
  visibleColumnKeys,
  () => nextTick(() => syncHeaderDraggableWhenReady()),
  { immediate: true },
)


// ---------- 责任人列：点击编辑图标弹出弹窗，支持新增/删除/修改（多人用 + 连接） ----------
const ownerDialogVisible = ref(false)
const ownerSaving = ref(false)
const ownerTarget = ref<any>(null)
// 弹窗内按「一人一项」编辑：每项 { name, isNew }；isNew 用于新增项自动聚焦并带删除按钮
const ownerItems = ref<{ name: string; isNew?: boolean }[]>([])
const ownerInputRefs = ref<any[]>([])

function openOwnerDialog(row: any) {
  ownerTarget.value = row
  const parts = String(row.owner || '')
    .split('+')
    .map(s => s.trim())
    .filter(Boolean)
  ownerItems.value = parts.length ? parts.map(name => ({ name })) : [{ name: '', isNew: true }]
  ownerDialogVisible.value = true
}

function addOwnerItem() {
  ownerItems.value.push({ name: '', isNew: true })
  nextTick(() => {
    const el = ownerInputRefs.value[ownerItems.value.length - 1]
    el?.focus?.()
  })
}

function removeOwnerItem(index: number) {
  ownerItems.value.splice(index, 1)
}

async function saveOwner() {
  if (!ownerTarget.value || ownerSaving.value) return
  const names = ownerItems.value.map(it => it.name.trim()).filter(Boolean)
  const joined = names.join('+')
  if (joined.length > 500) {
    ElMessage.warning(t('inventory.ownerTooLong'))
    return
  }
  ownerSaving.value = true
  try {
    const { data } = await inventoryApi.updateOwner(ownerTarget.value.id, joined)
    if (data.code === 200) {
      ownerTarget.value.owner = (data.data && data.data.owner) || null
      ownerDialogVisible.value = false
      ElMessage.success(t('inventory.ownerSaved'))
    } else {
      ElMessage.error(data.message || t('inventory.ownerSaveFailed'))
    }
  } catch (e: any) {
    ElMessage.error(e.response?.data?.message || t('inventory.ownerSaveFailed'))
  } finally {
    ownerSaving.value = false
  }
}

// ---------- 备注列：点击编辑图标弹出弹窗编辑 ----------
const remarkDialogVisible = ref(false)
const remarkSaving = ref(false)
// 当前编辑行（保存成功后就地更新 row.remark）
const remarkTarget = ref<any>(null)
const remarkForm = ref('')

function openRemarkDialog(row: any) {
  remarkTarget.value = row
  remarkForm.value = row.remark || ''
  remarkDialogVisible.value = true
}

async function saveRemark() {
  if (!remarkTarget.value || remarkSaving.value) return
  const text = remarkForm.value.trim()
  if (text.length > 100) {
    ElMessage.warning(t('inventory.remarkTooLong'))
    return
  }
  remarkSaving.value = true
  try {
    const { data } = await inventoryApi.updateRemark(remarkTarget.value.id, text)
    if (data.code === 200) {
      // 后端返回的 remark 为 null 表示已清空；就地更新当前行
      remarkTarget.value.remark = (data.data && data.data.remark) || null
      remarkDialogVisible.value = false
      ElMessage.success(t('inventory.remarkSaved'))
    } else {
      ElMessage.error(data.message || t('inventory.remarkSaveFailed'))
    }
  } catch (e: any) {
    ElMessage.error(e.response?.data?.message || t('inventory.remarkSaveFailed'))
  } finally {
    remarkSaving.value = false
  }
}

function handlePageChange(val: number) {
  currentPage.value = val
  loadInventory()
}

function handleSizeChange(val: number) {
  pageSize.value = val
  currentPage.value = 1
  loadInventory()
}

// 平台集合变化时：重置不再适用的子筛选并重查
// - 仅纯亚马逊选择保留 warehouse_type（混合多选时无统一口径）
// - 选中平台全部属于「国家维度平台」时才保留 country
watch(selectedPlatform, (platforms) => {
  const pureAmazon = platforms.length === 1 && platforms[0] === '亚马逊'
  const pureCountry = platforms.length > 0 && platforms.every(p => COUNTRY_PLATFORMS.includes(p))
  if (!pureAmazon) selectedWarehouseType.value = []
  if (!pureCountry) selectedCountry.value = [] // 不同平台国家列表不同，需重置
  // 仓库 tag 选中同步收窄到所选平台（不属于所选平台的 id 清掉）
  pruneWarehouseSelection()
  currentPage.value = 1
  loadInventory()
})

watch(selectedCountry, () => {
  // 国家层变化时同步裁剪仓库选中（已选仓库不在新国家范围里时清掉）
  pruneWarehouseSelection()
  currentPage.value = 1
  loadInventory()
})

watch(selectedWarehouseType, () => {
  // 仓库类型层变化时同步裁剪仓库选中（已选仓库不在新仓库类型范围里时清掉）
  pruneWarehouseSelection()
  currentPage.value = 1
  loadInventory()
})

watch(activeTab, () => {
  currentPage.value = 1
  loadInventory()
  // 仓库 tag 面板：切 Tab 换成对应仓的清单（有缓存直接复用）；
  // 仓库 id 是 Tab 内语义（国内/海外 id 不同），选中集合一并清空
  selectedWarehouseIds.value = []
  loadWarehouses()
  // 两个 Tab 的列集合不同，列顺序由 orderedColumnKeys 的 watch 自动按各自配置重算
})

// 国内仓平台切换时重新加载（仓库 tag 选中同步收窄到所选金蝶云平台）
watch(selectedDomesticPlatform, () => {
  pruneWarehouseSelection()
  currentPage.value = 1
  loadInventory()
})

function getStockColor(qty: number) {
  if (qty <= 0) return 'danger'
  if (qty < 10) return 'warning'
  return 'success'
}

/** 复制 SKU 编码到剪贴板（带非安全上下文降级兼容） */
async function copySku(sku?: string) {
  if (!sku) {
    ElMessage.warning(t('inventory.noSkuToCopy'))
    return
  }
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(sku)
    } else {
      // 兼容降级：非安全上下文（如 http 局域网访问）时用临时 textarea 复制
      const textarea = document.createElement('textarea')
      textarea.value = sku
      textarea.style.position = 'fixed'
      textarea.style.opacity = '0'
      document.body.appendChild(textarea)
      textarea.select()
      document.execCommand('copy')
      document.body.removeChild(textarea)
    }
    ElMessage.success(`${t('inventory.copiedPrefix')}${sku}`)
  } catch {
    ElMessage.error(t('inventory.copyFailed'))
  }
}

// ---------- 导出表格 ----------
// 权限：国内仓 export:domestic / 海外仓 export:overseas 各自独立
// 与后端 require_permission 同码，前端只做显隐，后端强制校验
const canExportDomestic = computed(() => authStore.hasPerm('export:domestic'))
const canExportOverseas = computed(() => authStore.hasPerm('export:overseas'))
// 当前 Tab 是否有导出权限（切 Tab 后按钮随之显隐）
const canExport = computed(() =>
  activeTab.value === 'domestic' ? canExportDomestic.value : canExportOverseas.value
)
const exportLoading = ref(false)

/** 当前筛选条件（用于导出与提示），按 Tab 分别收集 */
const currentFilters = computed(() => {
  // 覆盖仓库 tag 筛选：两 Tab 通用
  const warehouseIds = selectedWarehouseIds.value.length ? selectedWarehouseIds.value : undefined
  // 可用库存区间：只填一端时传对应一端；两端都为数字才都传
  const stockMin = searchStockQtyMin.value === '' ? undefined : Number(searchStockQtyMin.value)
  const stockMax = searchStockQtyMax.value === '' ? undefined : Number(searchStockQtyMax.value)
  if (activeTab.value === 'domestic') {
    return {
      sku: searchSku.value || undefined,
      stock_qty_min: stockMin,
      stock_qty_max: stockMax,
      platform: selectedDomesticPlatform.value.length ? selectedDomesticPlatform.value : undefined,
      remark: searchRemark.value.trim() || undefined,
      warehouse_ids: warehouseIds,
    }
  }
  return {
    sku: searchSku.value || undefined,
    stock_qty_min: stockMin,
    stock_qty_max: stockMax,
    owner: searchOwner.value.trim() || undefined,
    remark: searchRemark.value.trim() || undefined,
    platform: selectedPlatform.value.length ? selectedPlatform.value : undefined,
    // 仅纯亚马逊选择用 warehouse_type（仓库类型，多选）；纯国家平台用 country（多选）；混合两者皆无
    warehouse_type: showWarehouseType.value && selectedWarehouseType.value.length ? selectedWarehouseType.value : undefined,
    country: showCountry.value && selectedCountry.value.length ? selectedCountry.value : undefined,
    warehouse_ids: warehouseIds,
  }
})

/** 筛选条件的中文描述，用于按钮 tooltip 与导出确认 */
const filterDesc = computed(() => {
  const parts: string[] = []
  const f = currentFilters.value
  if (f.sku) parts.push(`SKU: ${f.sku}`)
  const stockRange = f.stock_qty_min != null || f.stock_qty_max != null
    ? `${f.stock_qty_min ?? ''} - ${f.stock_qty_max ?? ''}`.trim()
    : ''
  if (stockRange) parts.push(`${t('inventory.available')}: ${stockRange}`)
  if (f.owner) parts.push(`${t('inventory.owner')}: ${f.owner}`)
  if (f.remark) parts.push(`${t('inventory.remark')}: ${f.remark}`)
  if (f.platform) parts.push(`${t('inventory.platform')}: ${(f.platform as string[]).join('、')}`)
  if (f.warehouse_type) parts.push(`${t('inventory.warehouseType')}: ${(f.warehouse_type as string[]).join('、')}`)
  if (f.country) parts.push(`国家: ${(f.country as string[]).join('、')}`)
  if (f.warehouse_ids) parts.push(`${t('inventory.warehouseCount')}: ${(f.warehouse_ids as number[]).length}`)
  return parts.length ? parts.join(' · ') : ''
})

const hasFilter = computed(() => !!filterDesc.value)

/**
 * 执行导出。
 * mode=filtered：带上当前 Tab 的筛选条件，导出「页面上看到的这批数据」（跨全部分页）
 * mode=all：不带任何筛选，导出当前账号数据权限内的全部库存
 */
async function handleExport(mode: 'filtered' | 'all') {
  if (exportLoading.value) return
  if (!canExport.value) {
    // 提示具体缺哪个仓的导出权限，便于用户找管理员精准开通
    const permName = activeTab.value === 'domestic'
      ? t('perms.node.export:domestic')
      : t('perms.node.export:overseas')
    ElMessage.warning(t('inventory.exportNoPerm').replace('{perm}', permName))
    return
  }

  exportLoading.value = true
  const tip = ElMessage({
    message: t('inventory.exporting'),
    type: 'info',
    duration: 0,
  })
  try {
    const params: InventoryExportParams = mode === 'all'
      ? { mode: 'all', ...sortParams.value }
      // 导出顺序与页面保持一致：带上当前列的排序
      : { mode: 'filtered', ...currentFilters.value, ...sortParams.value }

    const res = activeTab.value === 'domestic'
      ? await queryApi.exportDomesticInventory(params)
      : await queryApi.exportOverseasInventory(params)

    // 后端出错时会返回 JSON（而非文件流），responseType=blob 下需要手动解析出错误文案
    const blob = res.data as Blob
    if (blob.type.includes('application/json')) {
      const text = await blob.text()
      let msg = t('inventory.exportFailed')
      try {
        const json = JSON.parse(text)
        msg = json.message || json.detail || msg
      } catch { /* 非 JSON 时用通用文案 */ }
      ElMessage.error(msg)
      return
    }

    // 文件名优先取后端 Content-Disposition（含中文时是 filename*=UTF-8''...）
    const filename = parseFilename(res.headers?.['content-disposition']) || defaultExportFilename(mode)
    saveBlob(blob, filename)

    const rows = Number(res.headers?.['x-export-rows'] || 0)
    ElMessage.success(t('inventory.exportSuccess').replace('{count}', String(rows || '-').toLocaleString()))
  } catch (e: any) {
    // 403（无权限）/ 400（超上限）等：错误体是 blob，需先读文本
    let msg = t('inventory.exportFailed')
    const data = e?.response?.data
    if (data instanceof Blob) {
      try {
        const json = JSON.parse(await data.text())
        msg = json.message || json.detail || msg
      } catch { /* 保留通用文案 */ }
    } else if (e?.response?.data?.message) {
      msg = e.response.data.message
    } else if (e?.message) {
      msg = e.message
    }
    ElMessage.error(msg)
  } finally {
    tip.close()
    exportLoading.value = false
  }
}

/** 解析 Content-Disposition 中的文件名（兼容 filename*=UTF-8'' 与普通 filename） */
function parseFilename(disposition?: string): string {
  if (!disposition) return ''
  const star = /filename\*=UTF-8''([^;]+)/i.exec(disposition)
  if (star?.[1]) {
    try {
      return decodeURIComponent(star[1].trim())
    } catch {
      /* 解码失败回退到普通 filename */
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(disposition)
  return plain?.[1]?.trim() || ''
}

function defaultExportFilename(mode: 'filtered' | 'all'): string {
  const scope = activeTab.value === 'domestic' ? '国内仓' : '海外仓'
  const modeLabel = mode === 'all' ? '全量' : '筛选'
  return `库存_${scope}_${modeLabel}_${dayjs().format('YYYYMMDD_HHmmss')}.xlsx`
}

/** 触发浏览器下载 */
function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  // 稍后释放，避免部分浏览器下载中断
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

// ---------- 库存详情弹窗（按入库批次展开） ----------
// 支持两种数据源，后端统一成同一份接口返回：
//   · 字米美国「一件代发库存」— 纵向展开表，一行一个入库批次
//   · 字米前置转运仓美国 — 两个 Sheet，批次按 (sku, 货架) 从「库存明细信息」取
// 列表接口为了瘦身，raw_data.rows 只带第一行，所以批次明细要进弹窗时单独请求 /inventory/detail/{id}。

const detailDialogVisible = ref(false)
// 当前查看的行（标题区展示 SKU / 品名 / 仓库）
const detailTarget = ref<any>(null)
// 弹窗批次数据（来自详情接口），加载中/失败状态分开管理，避免弹窗闪现「无批次」
const detailLoading = ref(false)
const detailBatches = ref<any[]>([])

/**
 * 哪些数据源提供入库批次明细（按入库批次展开）。
 * 用白名单而不是「有 rows 就放行」：rows[0] 是所有来源都有的业务行，
 * 用它判断会让每个仓库都冒出可点击入口，点开却是空的。
 * 库龄视图的判定见下方 hasAgeBuckets()。
 */
const DETAIL_WAREHOUSE_TYPES = ['字米美国', '字米前置转运仓美国']

/** 存放天数分档：久未动销的批次要能一眼看出（>=180 天橙、>=365 天红） */
// function ageOfDays(days: number): 'primary' | 'warning' | 'danger' {
//   if (days >= 365) return 'danger'
//   if (days >= 180) return 'warning'
//   return 'primary'
// }

/**
 * 详情接口返回的批次 → 表格行。
 * count > 1 表示源表里这条记录重复出现了 N 次（库中 raw_data.rows 保留全部原始行，
 * 后端只在返回时折叠），页面把重复次数标出来，避免用户以为数据丢了。
 */
const detailRows = computed<any[]>(() =>
  detailBatches.value.map((r: any) => ({
    inboundId: r.inbound_id || '-',
    shelf: r.shelf || '-',
    qty: r.qty === '' || r.qty == null ? '-' : r.qty,
    inboundTime: r.inbound_time || '-',
    // 存放天数可能是字符串，统一转数字用于分档，非数字时按 null 处理
    days: Number(r.days) >= 0 ? Number(r.days) : null,
    count: Number(r.count) > 1 ? Number(r.count) : 0,
  }))
)

/** 源表原始行数（折叠前），用于在底部说明「重复了多少行」 */
const detailRawRows = ref(0)
/** 详情接口返回的代表货架（列表行拿不到时兜底） */
const detailShelf = ref('')

// ---------- 库龄分档（Shopee 亚马逊 马来西亚/泰国「仓内总库存」表） ----------
// 数据直接取自列表行自带的 raw_data（列表接口已经返回，行对象上也被平铺了一份），
// 点开弹窗时**不发任何请求**，纯前端读字段即可。
const AGE_BUCKET_LABELS = ['0-30天', '31-60天', '61-90天', '91-120天',
  '121-150天', '151-180天', '181-360天', '360天以上']

// 档位越旧越红：与「存放天数」标签的语义保持一致
const AGE_BUCKET_LEVEL: Record<string, string> = {
  '0-30天': 'fresh', '31-60天': 'normal', '61-90天': 'normal',
  '91-120天': 'warn', '121-150天': 'warn', '151-180天': 'warn',
  '181-360天': 'stale', '360天以上': 'danger',
}

/** 取字段：优先平铺行，再回落 raw_data（列表接口两种都带，翻一遍更稳） */
function pickRawField(row: any, key: string): any {
  if (row && row[key] !== undefined) return row[key]
  return row?.raw_data ? row.raw_data[key] : undefined
}

/**
 * 该行是否有库龄分档数据。
 * 判定依据是「有没有 8 个档位字段中的任意一个」，不依赖仓库名/平台名——
 * Shopee 亚马逊 马来西亚/泰国 等都是同一套表头，名字变来变去反而容易漏。
 */
function hasAgeBuckets(row: any): boolean {
  return AGE_BUCKET_LABELS.some((k) => pickRawField(row, k) !== undefined)
}

/** 当前行是否走库龄视图（批次白名单仓库优先走批次，避免字米系列被误判） */
const isAgeView = computed(() => {
  const row = detailTarget.value
  if (!row) return false
  if (DETAIL_WAREHOUSE_TYPES.includes(row?.warehouse?.warehouse_type)) return false
  return hasAgeBuckets(row)
})

function canShowDetail(row: any): boolean {
  return DETAIL_WAREHOUSE_TYPES.includes(row?.warehouse?.warehouse_type) || hasAgeBuckets(row)
}

/** 8 档明细：数量、占比都在这里算好，模板只负责渲染 */
const ageRows = computed(() => {
  const row = detailTarget.value
  if (!row) return []
  return AGE_BUCKET_LABELS
    .filter((label) => pickRawField(row, label) !== undefined)
    .map((label) => {
      const raw = pickRawField(row, label)
      const qty = Number(raw)
      return {
        label,
        raw,
        qty: Number.isFinite(qty) ? qty : 0,
        level: AGE_BUCKET_LEVEL[label] || 'normal',
      }
    })
})

/** 8 档合计（源表「仓内总库存」可能大于它，两者都展示，不做相等校验） */
const ageTotal = computed(() => ageRows.value.reduce((s, r) => s + r.qty, 0))

/** 占比按 8 档合计算，全为 0 时给 0，避免除零 */
function ageShare(qty: number): number {
  return ageTotal.value > 0 ? qty / ageTotal.value : 0
}

/** 仓内总库存：源表字段原值，拿不到就退回列表库存数 */
const ageStockTotal = computed(() => {
  const v = pickRawField(detailTarget.value, '仓内总库存')
  return v === undefined || v === null || v === '' ? null : v
})

/** 库龄超过 90 天的量：跨境仓压货的主要风险指标 */
const ageOver90 = computed(() =>
  ageRows.value
    .filter((r) => ['91-120天', '121-150天', '151-180天', '181-360天', '360天以上'].includes(r.label))
    .reduce((s, r) => s + r.qty, 0)
)

/** 360 天以上：基本等于死库存，单独提示 */
const ageOver365 = computed(() => {
  const hit = ageRows.value.find((r) => r.label === '360天以上')
  return hit ? hit.qty : 0
})

/** 库龄档位配色 class */
function ageLevelClass(level: string): string {
  return `age-${level}`
}

function loadDetail(row: any) {
  detailBatches.value = []
  detailShelf.value = row?.货架 || row?.raw_data?.货架 || ''
  detailLoading.value = false
  // 库龄视图：数据全在行自带的 raw_data 里，不请求接口
  if (isAgeView.value) return
  fetchBatches(row)
}

/** 批次视图才走接口（列表接口裁剪过 rows，明细必须单独取） */
async function fetchBatches(row: any) {
  detailLoading.value = true
  detailRawRows.value = 0
  try {
    const { data } = await inventoryApi.detail(row.id)
    if (data.code === 200 || data.success) {
      detailBatches.value = (data.data && data.data.rows) || []
      detailRawRows.value = Number(data.data?.rawRows) || detailBatches.value.length
      detailShelf.value = data.data?.shelf || detailShelf.value
    } else {
      ElMessage.error(t('inventory.detailLoadFailed'))
    }
  } catch (e) {
    console.error('加载库存详情失败', e)
    ElMessage.error(t('inventory.detailLoadFailed'))
  } finally {
    detailLoading.value = false
  }
}

/** 各批次库存合计（与列表里的「库存总数」口径不同，这是按批次累加的实际在库量） */
const detailTotalQty = computed(() =>
  detailRows.value.reduce((sum, r) => sum + (Number(r.qty) || 0) * (Number(r.count) || 1), 0)
)

/** 原始入库批次数（折叠前），让底部文案与「源表共 XX 行」口径一致 */
const detailBatchCount = computed(() =>
  detailRows.value.reduce((sum, r) => sum + (Number(r.count) || 1), 0)
)

/** 存放最久的批次数（用于弹窗提示「存在 XX 天以上库存」） */
// const detailMaxDays = computed(() =>
//   detailRows.value.reduce((max, r) => (r.days != null && r.days > max ? r.days : max), 0)
// )

function openDetailDialog(row: any) {
  // 兜底：不在白名单的数据源不响应点击（正常渲染时不会出现入口）
  if (!canShowDetail(row)) return
  detailTarget.value = row
  detailDialogVisible.value = true
  loadDetail(row)
}

onMounted(() => {
  loadInventory()
  // 权限内仓库清单：tag 筛选面板的数据源（按当前 Tab 拉取，另一 Tab 切换时再取）
  loadWarehouses()
  // 首屏挂载后再兜一次：watch 的 immediate 在挂载前就触发了，表头 DOM 尚未存在
  nextTick(() => syncHeaderDraggableWhenReady())
  // 持续监听表头重建，保证任何一次重渲染后 draggable 都能补上
  nextTick(() => startHeaderObserver())
})

onBeforeUnmount(() => {
  headerObserver?.disconnect()
  headerObserver = null
})
</script>

<template>
  <div class="inventory-container">
    <!-- 顶部标题栏 -->
    <!-- 顶部标题栏 -->
    <PageHeader :icon="Box" :title="t('inventory.title')">
      <template #actions>
        <!-- 导出按钮：移到页面顶栏，更显眼 -->
        <el-dropdown
          v-if="canExport"
          trigger="click"
          :disabled="exportLoading"
          @command="handleExport"
        >
          <el-button type="success" :icon="Download" :loading="exportLoading" round>
            {{ t('inventory.export') }}
          </el-button>
          <template #dropdown>
            <el-dropdown-menu class="export-dropdown-menu">
              <el-dropdown-item command="filtered" :disabled="!hasFilter">
                <div class="export-item-wrap">
                  <span class="export-item">{{ t('inventory.exportFiltered') }}</span>
                  <span class="export-item-hint">
                    {{ hasFilter ? t('inventory.exportCurrentHint').replace('{cond}', filterDesc) : t('inventory.exportNoFilter') }}
                  </span>
                </div>
              </el-dropdown-item>
              <el-dropdown-item command="all" divided>
                <div class="export-item-wrap">
                  <span class="export-item">{{ t('inventory.exportAll') }}</span>
                  <span class="export-item-hint">{{ t('inventory.exportAllHint') }}</span>
                </div>
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>

        <el-button type="primary" :icon="Refresh" @click="loadInventory" :loading="loading" round>
          {{ t('inventory.refresh') }}
        </el-button>
      </template>
    </PageHeader>

    <!-- 数据概览卡片 -->
    <el-row :gutter="20" class="stats-row">
      <el-col :span="8">
        <div class="stat-card">
          <div class="stat-icon-wrapper blue">
            <el-icon><Box /></el-icon>
          </div>
          <div class="stat-info">
            <span class="stat-label">{{ t('inventory.totalSkus') }}</span>
            <span class="stat-value">{{ totalSkus.toLocaleString() }}</span>
          </div>
        </div>
      </el-col>
      <el-col :span="8">
        <div class="stat-card">
          <div class="stat-icon-wrapper orange">
            <el-icon><Location /></el-icon>
          </div>
          <div class="stat-info">
            <span class="stat-label">{{ t('inventory.warehouseCount') }}</span>
            <span class="stat-value">{{ stats.warehouseCount }}</span>
          </div>
        </div>
      </el-col>
      <el-col :span="8">
        <div class="stat-card">
          <div class="stat-icon-wrapper green">
            <el-icon><Ship /></el-icon>
          </div>
          <div class="stat-info">
            <span class="stat-label">{{ t('inventory.totalStock') }}</span>
            <span class="stat-value">{{ stats.totalStock.toLocaleString() }}</span>
          </div>
        </div>
      </el-col>
    </el-row>

    <!-- 搜索条件卡片：独立一张卡，放在 Tab 卡片上方 -->
    <el-card class="search-card" shadow="never">
      <!-- 覆盖仓库 tag 筛选：权限内全部仓库，点击选中/取消（多选，作为 warehouse_ids 过滤条件） -->
      <div class="wh-filter-bar" v-if="warehousesList.length || warehousesLoading">
        <div class="wh-filter-head">
          <div class="wh-filter-title">
            <span class="wh-filter-kicker">{{ t('inventory.warehouseFilterTitle') }}</span>
            <span
              v-if="warehousesList.length"
              class="wh-filter-count"
              :class="{ 'has-value': selectedWarehouseIds.length > 0 }"
            >{{ selectedWarehouseIds.length }}/{{ visibleWarehouses.length }}</span>
          </div>
          <div class="wh-filter-tools">
            <span v-if="selectedWarehouseIds.length" class="wh-filter-selection">{{ selectedWarehouseIds.length }} {{ t('inventory.warehouseFilterSelected') }}</span>
            <el-button
              v-if="selectedWarehouseIds.length"
              link
              type="primary"
              size="small"
              class="wh-filter-clear"
              @click="clearWarehouseFilter"
            >{{ t('inventory.warehouseFilterClear') }}</el-button>
            <button
              type="button"
              class="wh-filter-toggle"
              :class="{ 'is-open': whFilterOpen }"
              :title="whFilterOpen ? (i18n.locale === 'en' ? 'Collapse' : '收起') : (i18n.locale === 'en' ? 'Expand' : '展开')"
              :aria-expanded="whFilterOpen"
              @click="whFilterOpen = !whFilterOpen"
            >
              <el-icon><ArrowDown /></el-icon>
            </button>
          </div>
        </div>

        <div v-show="whFilterOpen" class="wh-filter-body" v-loading="warehousesLoading">
          <div v-if="warehouseGroups.length" class="warehouse-filter-groups">
            <div v-for="group in warehouseGroups" :key="group.platform" class="warehouse-group">
              <div class="warehouse-group-head">
                <span class="warehouse-group-label">{{ group.platform }}</span>
                <span class="warehouse-group-line"></span>
                <span class="warehouse-group-count">{{ group.items.length }}</span>
                <button
                  type="button"
                  class="warehouse-group-select-all"
                  :class="{
                    'is-all': isGroupAllSelected(group),
                    'is-partial': isGroupPartialSelected(group),
                  }"
                  :aria-pressed="isGroupAllSelected(group)"
                  @click="toggleGroupWarehouseFilter(group)"
                >
                  <span class="warehouse-group-select-all-check">
                    <el-icon v-if="isGroupAllSelected(group)"><Check /></el-icon>
                    <span v-else-if="isGroupPartialSelected(group)" class="is-partial-mark"></span>
                  </span>
                  {{ isGroupAllSelected(group) ? t('inventory.warehouseFilterUnselectAll') : t('inventory.warehouseFilterSelectAll') }}
                </button>
              </div>
              <div class="warehouse-group-tags">
                <button
                  v-for="wh in group.items"
                  :key="wh.id"
                  type="button"
                  class="wh-chip"
                  :class="{ 'is-selected': selectedWarehouseIds.includes(wh.id) }"
                  :title="warehouseLabel(wh)"
                  :aria-pressed="selectedWarehouseIds.includes(wh.id)"
                  @click="toggleWarehouseFilter(wh.id)"
                >
                  <span class="wh-chip-check">
                    <el-icon v-if="selectedWarehouseIds.includes(wh.id)"><Check /></el-icon>
                  </span>
                  <span class="wh-chip-text">{{ warehouseLabel(wh) }}</span>
                </button>
              </div>
            </div>
          </div>
          <!-- 平台已选但该平台下没有可见仓库时给出提示，避免面板空白看不懂 -->
          <span v-else-if="warehousesList.length" class="warehouse-filter-empty">
            {{ t('inventory.warehouseFilterEmpty') }}
          </span>
        </div>
      </div>

      <div class="search-bar">
        <!-- 左侧：筛选条件 + SKU 输入 -->
        <div class="search-fields">
          <template v-if="activeTab === 'domestic'">
            <el-select
              v-model="selectedDomesticPlatform"
              :placeholder="t('inventory.selectPlatform')"
              clearable
              multiple
              collapse-tags
              collapse-tags-tooltip
              class="filter-select filter-select-multi"
            >
              <el-option
                v-for="opt in domesticPlatformOptions"
                :key="opt.value"
                :label="opt.label"
                :value="opt.value"
              />
            </el-select>
          </template>

          <template v-else>
            <!-- 平台选择（多选） -->
            <el-select
              v-model="selectedPlatform"
              :placeholder="t('inventory.selectPlatform')"
              clearable
              multiple
              collapse-tags
              collapse-tags-tooltip
              class="filter-select filter-select-multi"
            >
              <el-option
                v-for="opt in platformOptions"
                :key="opt.value"
                :label="opt.label"
                :value="opt.value"
              />
            </el-select>

            <!-- 亚马逊平台：仓库类型多选筛选 -->
            <el-select
              v-if="showWarehouseType"
              v-model="selectedWarehouseType"
              :placeholder="t('inventory.warehouseType')"
              clearable
              multiple
              collapse-tags
              collapse-tags-tooltip
              class="filter-select filter-select-multi"
            >
              <el-option
                v-for="opt in warehouseTypeOptions"
                :key="opt.value"
                :label="opt.label"
                :value="opt.value"
              />
            </el-select>

            <!-- 非亚马逊非金蝶平台：国家多选筛选 -->
            <el-select
              v-else-if="showCountry"
              v-model="selectedCountry"
              :placeholder="t('inventory.selectCountry')"
              clearable
              multiple
              collapse-tags
              collapse-tags-tooltip
              class="filter-select filter-select-multi"
            >
              <el-option
                v-for="opt in countryOptions"
                :key="opt.value"
                :label="opt.label"
                :value="opt.value"
              />
            </el-select>
          </template>

          <el-input
            v-model="searchSku"
            :placeholder="t('inventory.searchPlaceholder')"
            class="premium-search"
            clearable
            @keyup.enter="handleSearch"
            @clear="handleSearch"
          >
            <template #prefix>
              <el-icon><Search /></el-icon>
            </template>
          </el-input>

          <!-- 海外仓专属：责任人模糊搜索 -->
          <el-input
            v-if="activeTab === 'overseas'"
            v-model="searchOwner"
            :placeholder="t('inventory.ownerSearchPlaceholder')"
            class="premium-search"
            clearable
            @keyup.enter="handleSearch"
            @clear="handleSearch"
          >
            <template #prefix>
              <el-icon><User /></el-icon>
            </template>
          </el-input>

          <!-- 备注模糊搜索（国内仓 / 海外仓通用） -->
          <el-input
            v-model="searchRemark"
            :placeholder="t('inventory.remarkSearchPlaceholder')"
            class="premium-search"
            maxlength="100"
            clearable
            @keyup.enter="handleSearch"
            @clear="handleSearch"
          >
            <template #prefix>
              <el-icon><Document /></el-icon>
            </template>
          </el-input>

          <!-- 可用库存数量区间搜索：整体一个输入框外观，内嵌两个无边框输入框（最小 ~ 最大），只有一个叉号 -->
          <div class="stock-range-box premium-search">
            <el-icon class="stock-range-icon"><Coin /></el-icon>
            <input
              v-model="searchStockQtyMin"
              class="stock-range-input"
              type="text"
              inputmode="decimal"
              :placeholder="t('inventory.stockQtyMinPlaceholder')"
              @input="onStockQtyInput(($event.target as HTMLInputElement).value, 'min')"
              @keyup.enter="handleSearch"
            />
            <span class="stock-range-sep">~</span>
            <input
              v-model="searchStockQtyMax"
              class="stock-range-input"
              type="text"
              inputmode="decimal"
              :placeholder="t('inventory.stockQtyMaxPlaceholder')"
              @input="onStockQtyInput(($event.target as HTMLInputElement).value, 'max')"
              @keyup.enter="handleSearch"
            />
            <el-icon
              v-if="searchStockQtyMin || searchStockQtyMax"
              class="stock-range-clear"
              @click="clearStockQty"
            ><CircleClose /></el-icon>
          </div>
        </div>

        <!-- 右侧：搜索 / 重置 按钮 -->
        <div class="search-actions">
          <el-button type="primary" @click="handleSearch">
            <el-icon><Search /></el-icon>
            <span>{{ t('inventory.searchBtn') }}</span>
          </el-button>
          <el-button @click="handleReset">
            <el-icon><RefreshLeft /></el-icon>
            <span>{{ t('inventory.resetBtn') }}</span>
          </el-button>
        </div>
      </div>
    </el-card>

    <!-- 主体内容卡片（Tab + 表格） -->
    <el-card class="main-content-card" shadow="never">

      <!-- Tab 切换行 -->
      <div class="filter-toolbar">
        <div class="toolbar-left">
          <el-tabs v-model="activeTab" class="modern-tabs">
            <el-tab-pane v-if="showDomesticTab" name="domestic">
              <template #label>
                <span class="tab-label">
                  <el-icon><Location /></el-icon> {{ t('inventory.domestic') }}
                </span>
              </template>
            </el-tab-pane>
            <el-tab-pane v-if="showOverseasTab" name="overseas">
              <template #label>
                <span class="tab-label">
                  <el-icon><Ship /></el-icon> {{ t('inventory.overseas') }}
                </span>
              </template>
            </el-tab-pane>
          </el-tabs>
        </div>
      </div>

      <!-- 表格区域 -->
      <div
        class="table-wrapper-premium"
        @dragstart="onHeaderAreaDragStart"
        @dragover="onHeaderAreaDragOver"
        @drop="onHeaderAreaDrop"
        @dragend="onHeaderDragEnd"
      >
        
        <!-- 海外仓表格 -->
        <el-table
          ref="tableRef"
          :data="inventory"
          v-loading="loading"
          style="width: 100%"
          height="calc(100vh - 460px)"
          row-class-name="premium-table-row"
          :header-cell-class-name="headerCellClass"
        >
          <!-- NO. 序号列：固定第一，不可拖动，不参与排序 -->
          <el-table-column label="NO." min-width="70" align="center" column-key="no">
            <template #default="{ $index }">
              <span class="index-badge">{{ (currentPage - 1) * pageSize + $index + 1 }}</span>
            </template>
          </el-table-column>
          <template #empty>
            <el-empty :description="t('inventory.tableEmpty')" :image-size="96" />
          </template>
          <!-- 数据列：按 orderedColumnKeys 渲染，顺序即用户拖动后保存的顺序 -->
          <template v-for="colKey in orderedColumnKeys" :key="colKey">
          <el-table-column v-if="colKey === 'sku'" prop="original_sku" :label="t('inventory.skuCode')" min-width="150" column-key="sku">
            <template #default="{ row }">
              <div class="sku-cell" :title="row.original_sku || row.sku">
                <code class="code-text">{{ row.original_sku || row.sku }}</code>
                <el-icon class="copy-icon" :title="t('inventory.copy')" @click="copySku(row.original_sku || row.sku)">
                  <CopyDocument />
                </el-icon>
              </div>
            </template>
          </el-table-column>
          <el-table-column v-else-if="colKey === 'trackingNo'" prop="original_sku1" :label="t('inventory.trackingNo')" min-width="150" column-key="trackingNo">
            <template #default="{ row }">
              <div >{{ row.计划跟踪号 || '-' }}</div>
            </template>
          </el-table-column>
          <el-table-column v-else-if="colKey === 'warehouse'" prop="warehouse_name" :label="t('inventory.warehouseType')" min-width="150" column-key="warehouse">
            <template #default="{ row }">
              <!-- 空仓库：Shopee 印尼源表没有仓库列，SKU 在库里匹配不上时后端把仓库置空 -->
              <span v-if="row.is_warehouse_empty || !row.warehouse?.code" class="warehouse-empty">-</span>
              <span v-else class="warehouse-text"><el-icon><Ship /></el-icon> {{ row.warehouse.code }}</span>
            </template>
          </el-table-column>
          <el-table-column v-else-if="colKey === 'platform'" prop="warehouse_type" :label="t('inventory.platform')" min-width="120" align="center" column-key="platform">
            <template #default="{ row }">
              <el-tag v-if="row.warehouse?.platform" size="small" effect="plain">{{ row.warehouse.platform }}</el-tag>
              <span v-else>-</span>
            </template>
          </el-table-column>
          <el-table-column v-else-if="colKey === 'productName'" prop="unified_sku" :label="t('inventory.productName')" min-width="150" show-overflow-tooltip column-key="productName">
            <template #default="{ row }">
              {{ row.unified_sku || row.产品标题 || row.name_cn || '-' }}
            </template>
          </el-table-column>
          <el-table-column v-else-if="colKey === 'barcode'" prop="unified_sku" :label="t('inventory.barcode')" min-width="150" show-overflow-tooltip column-key="barcode">
            <template #default="{ row }">
              {{ row.产品条码 || row.产品代码 || row.条码 || row.spec || '-' }}
            </template>
          </el-table-column>
          <el-table-column v-else-if="colKey === 'available'" :label="t('inventory.available')" min-width="100" align="right" column-key="available">
            <!-- 列头排序开关：点击循环 默认 → 从大到小 → 从小到大（服务端排序，整表生效） -->
            <template #header>
              <div class="sort-header">
                <span>{{ t('inventory.available') }}</span>
                <el-tooltip :content="sortTipOf('stock_qty')" placement="top">
                  <el-icon
                    :class="['sort-icon', { active: !!orderOf('stock_qty') }]"
                    @click="toggleSort('stock_qty')"
                  >
                    <component :is="sortIconOf('stock_qty')" />
                  </el-icon>
                </el-tooltip>
              </div>
            </template>
            <template #default="{ row }">
              <!-- 仅「字米美国」可点击查看入库批次详情；其余仓库保持纯文本，不加手型/下划线 -->
              <span
                class="stock-value"
                :class="[getStockColor(row.stock_qty), { 'detail-trigger': canShowDetail(row) }]"
                @click="openDetailDialog(row)"
              >
                {{ row.stock_qty }}
              </span>
            </template>
          </el-table-column>
          <!-- eBay 专属：库龄 / 库龄段内最大库龄（数据源 raw_data，旧版表头没有这两列则显示 '-'） -->
          <el-table-column v-else-if="colKey === 'ebayAge'" prop="库龄" :label="t('inventory.ebayAgeBucket')" min-width="130" align="center" column-key="ebayAge">
            <template #default="{ row }">
              <span>{{ row.库龄 || '-' }}</span>
            </template>
          </el-table-column>
          <el-table-column v-else-if="colKey === 'ebayAgeMax'" prop="库龄段内最大库龄" :label="t('inventory.ebayAgeMax')" min-width="150" align="center" column-key="ebayAgeMax">
            <template #default="{ row }">
              <span>{{ row.库龄段内最大库龄 || '-' }}</span>
            </template>
          </el-table-column>
          <!-- 亚马逊中邮英国/中邮德国：库龄（raw_data.库龄分段 优先，回退 库龄 天数；中邮德国源表无该列，显示 '-'） -->
          <el-table-column v-else-if="colKey === 'postAge'" prop="库龄" :label="t('inventory.ebayAgeBucket')" min-width="130" align="center" column-key="postAge">
            <template #default="{ row }">
              <span>{{ formatAge(row) }}</span>
            </template>
          </el-table-column>
          <!-- 欧洲速派捷：库龄（raw_data.最大库龄，天；单批次时等于库龄） -->
          <el-table-column v-else-if="colKey === 'speedyAge'" prop="库龄" :label="t('inventory.ageDays')" min-width="110" align="center" column-key="speedyAge">
            <template #default="{ row }">
              <span>{{ speedyAgeOf(row) }}</span>
            </template>
          </el-table-column>
          <!-- 单位：仅国内仓展示；海外仓各平台源表没有稳定的单位字段，不再展示 -->
          <el-table-column v-else-if="colKey === 'unit'" prop="stock_unit" :label="t('inventory.unit')" min-width="120" align="center" column-key="unit">
             <template #default="{ row }">
               <span >{{ row.stock_unit || row.产品单位 || row.库存主单位 || '-' }}</span>
             </template>
          </el-table-column>
          <!-- 海外仓专属：责任人（来自责任人对应关系 Excel，经 sku_owner_map 回填，多人用+连接；支持弹窗编辑） -->
          <el-table-column v-else-if="colKey === 'owner'" prop="owner" :label="t('inventory.owner')" min-width="150" column-key="owner">
            <template #default="{ row }">
              <div class="remark-cell">
                <el-tooltip :content="row.owner || '-'" placement="top" :disabled="!row.owner">
                  <span class="remark-text">{{ row.owner || '-' }}</span>
                </el-tooltip>
                <el-tooltip :content="t('inventory.ownerEditTip')" placement="top">
                  <el-icon class="remark-edit-icon" @click="openOwnerDialog(row)">
                    <EditPen />
                  </el-icon>
                </el-tooltip>
              </div>
            </template>
          </el-table-column>
          <!-- 备注：点击编辑图标弹出弹窗编辑；重新导入时按 仓库+SKU 相同自动保留 -->
          <el-table-column v-else-if="colKey === 'remark'" prop="remark" :label="t('inventory.remark')" min-width="200" column-key="remark">
            <template #default="{ row }">
              <div class="remark-cell">
                <!-- 备注文本悬浮显示完整内容（限宽换行，防超长备注撑满整屏） -->
                <el-tooltip
                  :content="row.remark || '-'"
                  placement="top"
                  :disabled="!row.remark"
                  popper-class="remark-tooltip"
                >
                  <span class="remark-text">{{ row.remark || '-' }}</span>
                </el-tooltip>
                <el-tooltip :content="t('inventory.remarkEditTip')" placement="top">
                  <el-icon class="remark-edit-icon" @click="openRemarkDialog(row)">
                    <EditPen />
                  </el-icon>
                </el-tooltip>
              </div>
            </template>
          </el-table-column>
          <el-table-column v-else-if="colKey === 'importedAt'" :label="t('inventory.importedAt')" min-width="170" column-key="importedAt">
            <template #default="{ row }">
              <span class="time-text">{{ row.imported_at ? dayjs(row.imported_at).format('YYYY-MM-DD HH:mm:ss') : '-' }}</span>
            </template>
          </el-table-column>
          <!-- 入库时间：后端字段尚未提供，先占位显示 '-'；字段就绪后把 inbound_at 换成本字段即可 -->
          <el-table-column v-else-if="colKey === 'inboundAt'" prop="inbound_at" :label="t('inventory.inboundAt')" min-width="170" column-key="inboundAt">
            <!-- 列头排序开关：点击循环 默认 → 从晚到早 → 从早到晚（服务端排序，整表生效） -->
            <template #header>
              <div class="sort-header sort-header-left">
                <span>{{ t('inventory.inboundAt') }}</span>
                <el-tooltip :content="sortTipOf('inbound_at')" placement="top">
                  <el-icon
                    :class="['sort-icon', { active: !!orderOf('inbound_at') }]"
                    @click="toggleSort('inbound_at')"
                  >
                    <component :is="sortIconOf('inbound_at')" />
                  </el-icon>
                </el-tooltip>
              </div>
            </template>
            <template #default="{ row }">
              <!-- 仅「字米美国」可点击查看入库批次详情（同可用库存列） -->
              <span
                class="time-text"
                
                @click="openDetailDialog(row)"
              >
                {{ row.inbound_at ? dayjs(row.inbound_at).format('YYYY-MM-DD HH:mm:ss') : '-' }}
              </span>
            </template>
          </el-table-column>
          </template>
        </el-table>
      </div>

      <!-- 分页区域 -->
      <div class="pagination-premium">
        <el-pagination
          v-model:current-page="currentPage"
          v-model:page-size="pageSize"
          :page-sizes="[10, 20, 50, 100]"
          layout="total, sizes, prev, pager, next, jumper"
          :total="total"
          @size-change="handleSizeChange"
          @current-change="handlePageChange"
          background
        />
      </div>
    </el-card>

    <!-- 编辑责任人弹窗：支持新增 / 删除 / 修改（多人用 + 连接） -->
    <el-dialog
      draggable
      v-model="ownerDialogVisible"
      :title="t('inventory.ownerDialogTitle')"
      width="440px"
      destroy-on-close
    >
      <div class="remark-dialog-sku">
        <div class="remark-sku-label">SKU</div>
        <code class="code-text">{{ ownerTarget?.original_sku || ownerTarget?.sku || '-' }}</code>
      </div>
      <div class="owner-dialog-tip">{{ t('inventory.ownerDialogTip') }}</div>
      <div class="owner-item-list">
        <div v-for="(item, idx) in ownerItems" :key="idx" class="owner-item-row">
          <el-input
            :ref="(el: any) => (ownerInputRefs[idx] = el)"
            v-model="item.name"
            maxlength="50"
            clearable
            :placeholder="t('inventory.ownerPlaceholder')"
            @keyup.enter="addOwnerItem"
          />
          <el-tooltip :content="t('inventory.ownerRemoveTip')" placement="top">
            <el-button
              class="owner-remove-btn"
              type="danger"
              plain
              circle
              :disabled="ownerItems.length <= 1"
              @click="removeOwnerItem(idx)"
            >
              <el-icon><Delete /></el-icon>
            </el-button>
          </el-tooltip>
        </div>
      </div>
      <el-button class="owner-add-btn" link type="primary" @click="addOwnerItem">
        <el-icon><Plus /></el-icon> {{ t('inventory.ownerAdd') }}
      </el-button>
      <template #footer>
        <el-button round @click="ownerDialogVisible = false">{{ t('common.cancel') }}</el-button>
        <el-button type="primary" round :loading="ownerSaving" @click="saveOwner">
          {{ t('common.save') }}
        </el-button>
      </template>
    </el-dialog>

    <!-- 编辑备注弹窗 -->
    <el-dialog
      draggable
      v-model="remarkDialogVisible"
      :title="t('inventory.remarkDialogTitle')"
      width="480px"
      destroy-on-close
    >
      <!-- 目标 SKU 信息 -->
      <div class="remark-dialog-sku">
        <div class="remark-sku-label">SKU</div>
        <code class="code-text">{{ remarkTarget?.original_sku || remarkTarget?.sku || '-' }}</code>
      </div>
      <el-input
        v-model="remarkForm"
        type="textarea"
        :rows="3"
        maxlength="100"
        show-word-limit
        resize="none"
        :placeholder="t('inventory.remarkPlaceholder')"
      />
      <template #footer>
        <el-button round @click="remarkDialogVisible = false">{{ t('common.cancel') }}</el-button>
        <el-button type="primary" round :loading="remarkSaving" @click="saveRemark">
          {{ t('common.save') }}
        </el-button>
      </template>
    </el-dialog>

    <!-- 库存详情弹窗：按入库批次展开 raw_data.rows，或按库龄分档（Shopee 仓内总库存） -->
    <el-dialog
      draggable
      v-model="detailDialogVisible"
      :title="isAgeView ? t('inventory.ageTitle') : t('inventory.detailTitle')"
      width="720px"
      destroy-on-close
    >
      <!-- 目标 SKU 信息 -->
      <div class="detail-dialog-head">
        <div class="detail-sku-row">
          <span class="detail-label">SKU</span>
          <code class="code-text">{{ detailTarget?.sku || '-' }}</code>
          <el-icon
            v-if="detailTarget?.sku"
            class="copy-icon"
            :title="t('inventory.copy')"
            @click="copySku(detailTarget.sku)"
          >
            <CopyDocument />
          </el-icon>
        </div>
        <div class="detail-meta-row">
          <span class="detail-label">{{ t('inventory.productName') }}</span>
          <span class="detail-meta-text">{{ detailTarget?.name_cn || detailTarget?.name_en || '-' }}</span>
          <span class="detail-label" style="margin-left: 16px">{{ t('inventory.warehouseType') }}</span>
          <!-- 空仓库（SKU 在库里匹配不上）：后端把 name/code 返回 null，这里直接显示 - -->
          <span class="detail-meta-text">{{ detailTarget?.is_warehouse_empty ? '-' : (detailTarget?.warehouse?.name || detailTarget?.warehouse?.code || '-') }}</span>
        </div>
        <!-- 货架：来自列表行的 raw_data（raw_data.rows[0].货架 会被平铺到行对象上） -->
        <div v-if="detailTarget?.货架 || detailShelf" class="detail-meta-row">
          <span class="detail-label">{{ t('inventory.detailShelf') }}</span>
          <span class="detail-meta-text">{{ detailTarget?.货架 || detailShelf }}</span>
        </div>
        <!-- 仓内总库存：源表原值（可能大于 8 档之合），拿不到就展示 8 档合计 -->
        <div v-if="isAgeView" class="detail-meta-row">
          <span class="detail-label">{{ t('inventory.ageTotalLabel') }}</span>
          <span class="detail-meta-text">{{ ageStockTotal ?? ageTotal }}</span>
          <span v-if="ageOver365 > 0" class="age-danger-tip">
            {{ t('inventory.ageOver365Tip').replace('{qty}', String(ageOver365)) }}
          </span>
          <span v-else-if="ageOver90 > 0" class="age-warn-tip">
            {{ t('inventory.ageOldTip').replace('{qty}', String(ageOver90)) }}
          </span>
        </div>
      </div>

      <!-- 库龄分档：8 个区间的库存量与占比（bar 宽度即占比，一眼看出压货段） -->
      <div v-if="isAgeView" class="age-panel">
        <div v-if="ageRows.length" class="age-list">
          <div v-for="r in ageRows" :key="r.label" class="age-item">
            <span class="age-label">{{ r.label }}</span>
            <div class="age-bar-wrap">
              <div
                :class="['age-bar', ageLevelClass(r.level)]"
                :style="{ width: (ageShare(r.qty) * 100).toFixed(2) + '%' }"
              />
            </div>
            <span class="age-qty">{{ r.qty }}</span>
            <span class="age-share">{{ (ageShare(r.qty) * 100).toFixed(1) }}%</span>
          </div>
        </div>
        <el-empty v-else :description="t('inventory.ageEmpty')" :image-size="80" />
      </div>

      <!-- 批次明细表（数据来自详情接口，加载中先占位避免闪「无批次」） -->
      <el-table
        v-if="detailRows.length"
        :data="detailRows"
        size="small"
        max-height="380"
        class="detail-table"
      >
        <el-table-column prop="inboundId" :label="t('inventory.detailInboundId')" min-width="130" align="center">
          <template #default="{ row }">
            <code class="code-text">{{ row.inboundId }}</code>
          </template>
        </el-table-column>
        <!-- 货架：字米前置转运仓按货架位分批，这是它最关键的定位信息 -->
        <el-table-column prop="shelf" :label="t('inventory.detailShelf')" min-width="100" align="center">
          <template #default="{ row }">
            <span class="shelf-text">{{ row.shelf }}</span>
          </template>
        </el-table-column>
        <el-table-column prop="qty" :label="t('inventory.detailQty')" min-width="100" align="right">
          <template #default="{ row }">
            <span :class="['stock-value', Number(row.qty) > 0 ? 'success' : 'danger']">{{ row.qty }}</span>
          </template>
        </el-table-column>
         <!-- 相同记录数：源表里这条记录出现了几次。库中原始行完整保留，这里只是合并显示，
             标出来避免用户以为数据少了 -->
        <el-table-column :label="t('inventory.detailRepeat')" min-width="110" align="center">
          <template #default="{ row }">
            <span v-if="row.count" class="detail-repeat">×{{ row.count }}</span>
            <span v-else class="detail-repeat-none">1</span>
          </template>
        </el-table-column>
        <el-table-column prop="inboundTime" :label="t('inventory.detailInboundTime')" min-width="120" align="center">
          <template #default="{ row }">
            <span class="time-text">{{ row.inboundTime }}</span>
          </template>
        </el-table-column>
        <!-- <el-table-column prop="days" :label="t('inventory.detailAgeDays')" min-width="110" align="center">
          <template #default="{ row }">
            <el-tag
              v-if="row.days != null"
              :type="ageOfDays(row.days)"
              size="small"
              effect="light"
            >
              {{ row.days }}
            </el-tag>
            <span v-else>-</span>
          </template>
        </el-table-column> -->
       
      </el-table>

      <!-- 接口返回空批次（该行没有入库批次记录） -->
      <el-empty
        v-else-if="!detailLoading && !isAgeView"
        :description="t('inventory.detailEmpty')"
        :image-size="80"
      />
      <!-- 加载中：占位，避免空态与「加载中」互相闪烁 -->
      <div v-else-if="!isAgeView" v-loading="true" class="detail-loading-placeholder" />

      <template #footer>
        <div class="detail-footer">
          <span v-if="isAgeView && ageRows.length" class="detail-summary">
            {{ t('inventory.ageTotal').replace('{qty}', String(ageTotal)) }}
          </span>
          <span v-else-if="detailRows.length" class="detail-summary">
            {{ t('inventory.detailSummary')
              .replace('{batches}', String(detailBatchCount))
              .replace('{qty}', String(detailTotalQty))
               }}
            <!-- 源表存在大量重复行时，说明折叠前后的差异（库里存的是原始行，一条没丢） -->
            <!-- <template v-if="detailRawRows > detailRows.length">
              {{ t('inventory.detailRawRowsTip').replace('{raw}', String(detailRawRows)) }}
            </template> -->
          </span>
          <el-button round @click="detailDialogVisible = false">{{ t('common.close') }}</el-button>
        </div>
      </template>
    </el-dialog>
  </div>
</template>

<style lang="less" scoped>
.inventory-container {
  padding: 24px;
  background-color: #f8fafc;
  min-height: 100vh;
}

/* 顶部标题栏样式已抽取到 components/PageHeader.vue */
/* 导出下拉项：主标题 + 灰色说明两行，说明当前导出范围（过长自动换行，不截断） */
.export-item-wrap {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  max-width: 460px;
}

.export-item {
  display: block;
  flex-shrink: 0;
  font-weight: 600;
  color: #1e293b;
  line-height: 1.4;
}

.export-item-hint {
  display: block;
  font-size: 11px;
  color: #94a3b8;
  line-height: 1.5;
  white-space: normal;
  word-break: break-all;
  overflow-wrap: anywhere;
}

/* 统计卡片设计 */
.stats-row {
  margin-bottom: 16px;
}

.stat-card {
  background: white;
  border-radius: 12px;
  padding: 14px 16px;
  display: flex;
  align-items: center;
  gap: 14px;
  box-shadow: 0 1px 3px 0 rgba(0, 0, 0, 0.05);
  transition: transform 0.2s, box-shadow 0.2s;
}

.stat-card:hover {
  transform: translateY(-2px);
  box-shadow: 0 10px 15px -3px rgba(0, 0, 0, 0.05);
}

/* 覆盖仓库筛选：白色扁平面板 + 平台分组 + 小圆角勾选项 */
.wh-filter-bar {
  margin-bottom: 16px;
  padding: 14px 16px;
  background: #fff;
  border: 1px solid #e6edf5;
  border-radius: 10px;
}

.wh-filter-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 28px;
}

.wh-filter-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  line-height: 1.3;
}

.wh-filter-kicker {
  font-size: 13px;
  font-weight: 600;
  color: #334155;
  letter-spacing: 0.01em;
}

.wh-filter-count {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 8px;
  font-size: 11px;
  line-height: 22px;
  font-variant-numeric: tabular-nums;
  color: #64748b;
  background: #f1f5f9;
  border-radius: 5px;
}

.wh-filter-count.has-value {
  color: #2563eb;
  background: #eff6ff;
  font-weight: 600;
}

.wh-filter-tools {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
  flex-shrink: 0;
}

.wh-filter-selection {
  display: inline-block;
  font-size: 12px;
  color: #64748b;
  white-space: nowrap;
}

.wh-filter-clear {
  padding: 0;
  height: 24px;
  font-size: 12px;
}

.wh-filter-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid #e2e8f0;
  border-radius: 6px;
  background: #fff;
  color: #64748b;
  cursor: pointer;
  transition: border-color 0.18s, background-color 0.18s, color 0.18s;
}

.wh-filter-toggle:hover {
  border-color: #cbd5e1;
  color: #2563eb;
  background: #f8fafc;
}

.wh-filter-toggle .el-icon {
  font-size: 13px;
  transition: transform 0.22s ease;
}

.wh-filter-toggle.is-open .el-icon {
  transform: rotate(180deg);
}

.wh-filter-body {
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px solid #f1f5f9;
  min-height: 36px;
}

.warehouse-filter-groups {
  display: flex;
  flex-direction: column;
  gap: 16px;
  /* max-height: 252px; */
  overflow-y: auto;
  padding-right: 8px;
}

.warehouse-filter-groups::-webkit-scrollbar {
  width: 6px;
}

.warehouse-filter-groups::-webkit-scrollbar-thumb {
  background: #d7e0ea;
  border-radius: 3px;
}

.warehouse-filter-groups::-webkit-scrollbar-thumb:hover {
  background: #94a3b8;
}

.warehouse-group {
  min-width: 0;
}

.warehouse-group-head {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-bottom: 9px;
}

.warehouse-group-label {
  flex-shrink: 0;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--el-color-info);
  white-space: nowrap;
}

.warehouse-group-line {
  height: 1px;
  flex: 1;
  background: #eef2f6;
}

.warehouse-group-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  font-size: 11px;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
  color: #94a3b8;
  background: #f8fafc;
  border-radius: 5px;
}

.warehouse-group-select-all {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 7px 0 5px;
  font-size: 12px;
  line-height: 1;
  color: #64748b;
  background: transparent;
  border: none;
  border-radius: 5px;
  cursor: pointer;
  transition: color 0.15s ease, background-color 0.15s ease;
}

.warehouse-group-select-all:hover {
  color: #2563eb;
  background: #eff6ff;
}

.warehouse-group-select-all:focus-visible {
  outline: 2px solid #93c5fd;
  outline-offset: 1px;
}

.warehouse-group-select-all-check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 13px;
  height: 13px;
  box-sizing: border-box;
  color: #fff;
  background: #fff;
  border: 1px solid #cbd5e1;
  border-radius: 3px;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}

.warehouse-group-select-all-check .el-icon {
  font-size: 10px;
  font-weight: 700;
}

.warehouse-group-select-all.is-all {
  color: #1d4ed8;
  font-weight: 600;
}

.warehouse-group-select-all.is-all .warehouse-group-select-all-check {
  background: #2563eb;
  border-color: #2563eb;
}

.warehouse-group-select-all.is-partial {
  color: #1d4ed8;
}

.warehouse-group-select-all.is-partial .warehouse-group-select-all-check {
  border-color: #60a5fa;
  background: #eff6ff;
}

.warehouse-group-select-all .is-partial-mark {
  width: 7px;
  height: 2px;
  border-radius: 1px;
  background: #2563eb;
}

.warehouse-group-tags {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
  gap: 8px;
}

/* 仓库选项：小圆角矩形 + 勾选方框，避免胶囊与阴影造成视觉拥挤 */
.wh-chip {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-width: 0;
  min-height: 36px;
  padding: 6px 11px 6px 9px;
  box-sizing: border-box;
  text-align: left;
  font-size: 12.5px;
  line-height: 1.45;
  color: #475569;
  background: #fff;
  border: 1px solid #e2e8f0;
  border-radius: 7px;
  cursor: pointer;
  user-select: none;
  transition: border-color 0.16s ease, background-color 0.16s ease, color 0.16s ease;
}

.wh-chip:hover {
  color: #1d4ed8;
  border-color: #bfdbfe;
  background: #f8fbff;
}

.wh-chip:focus-visible {
  outline: 2px solid #93c5fd;
  outline-offset: 2px;
}

.wh-chip-check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 15px;
  height: 15px;
  flex-shrink: 0;
  box-sizing: border-box;
  color: #fff;
  background: #fff;
  border: 1px solid #cbd5e1;
  border-radius: 4px;
  transition: border-color 0.16s ease, background-color 0.16s ease;
}

.wh-chip-check .el-icon {
  font-size: 11px;
  font-weight: 700;
}

.wh-chip-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wh-chip.is-selected {
  color: #1d4ed8;
  background: #eff6ff;
  border-color: #93c5fd;
  font-weight: 600;
}

.wh-chip.is-selected:hover {
  color: #1d4ed8;
  background: #eaf3ff;
  border-color: #60a5fa;
}

.wh-chip.is-selected .wh-chip-check {
  background: #2563eb;
  border-color: #2563eb;
}

.warehouse-filter-empty {
  display: inline-block;
  padding: 4px 0;
  font-size: 12px;
  color: #94a3b8;
}

@media (max-width: 720px) {
  .wh-filter-bar {
    padding: 12px;
  }

  .wh-filter-selection {
    display: none;
  }

  .warehouse-group-tags {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 480px) {
  .wh-filter-bar {
    padding: 10px;
  }

  .warehouse-filter-groups {
    max-height: 300px;
  }
}

.stat-icon-wrapper {
  width: 40px;
  height: 40px;
  border-radius: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 18px;

  &.blue { background: #eff6ff; color: #3b82f6; }
  &.orange { background: #fff7ed; color: #f97316; }
  &.green { background: #f0fdf4; color: #22c55e; }
}

.stat-info {
  display: flex;
  flex-direction: column;
}

.stat-label {
  font-size: 12px;
  font-weight: 500;
  color: #94a3b8;
  margin-bottom: 2px;
}

.stat-value {
  font-size: 20px;
  font-weight: 700;
  color: #1e293b;
}

/* 主内容卡片 */
.main-content-card {
  border-radius: 20px;
  border: none;
  box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05) !important;
}

/* 搜索条件卡片：独立一张卡，与下方 Tab 卡片同样的圆角和阴影，间距收紧 */
.search-card {
  border-radius: 20px;
  border: none;
  box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05) !important;
  margin-bottom: 16px;
}

/* 卡片头：左侧标题，右侧导出 / 刷新按钮 */
.search-card :deep(.el-card__header) {
  padding: 12px 20px;
  border-bottom: 1px solid #f1f5f9;
}

.search-card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.search-card-title {
  font-size: 14px;
  font-weight: 600;
  color: #475569;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

/* 卡片内按钮统一小圆角（覆盖 Element Plus 默认 4px 之外的整体圆角感） */
.header-actions :deep(.el-button),
.search-actions :deep(.el-button) {
  border-radius: 6px;
}

/* 卡片自带内边距（Element Plus 默认 20px），这里统一收紧一点，
   让搜索行的视觉密度和原来贴在 Tab 卡片里时一致 */
.search-card :deep(.el-card__body) {
  padding: 16px 20px;
}

/* 搜索条件行 */
.search-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

/* 左侧筛选区：占据剩余宽度，把按钮挤到最右边 */
.search-fields {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  flex: 1;
  min-width: 0;
}

/* 右侧按钮区：固定在搜索卡片最右 */
.search-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

/* Tab 切换行（下边线分隔表格区域） */
.filter-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 20px;
  padding-bottom: 8px;
  border-bottom: 1px solid #f1f5f9;
  flex-wrap: wrap;
  gap: 12px;
}

.toolbar-left {
  display: flex;
  align-items: center;
  gap: 24px;
}

.filter-select {
  width: 200px;
}

.modern-tabs :deep(.el-tabs__header) {
  margin: 0;
  border-bottom: none;
}

.modern-tabs :deep(.el-tabs__nav-wrap::after) {
  display: none;
}

.tab-label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-weight: 600;
}

.premium-search {
  width: 200px;
}

/* 可用库存区间：整体一个输入框外观，内嵌两个无边框输入框，中间 ~，右侧一个叉号一次清空 */
.stock-range-box {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 250px;
  height: 32px;
  box-sizing: border-box;
  padding: 0 8px;
  border-radius: var(--el-border-radius-base);
  background: var(--el-fill-color-blank);
  box-shadow: 0 0 0 1px #e2e8f0 inset;
  transition: box-shadow .2s;
}

.stock-range-box:hover {
  box-shadow: 0 0 0 1px var(--el-color-primary-light-5) inset;
}

.stock-range-box:focus-within {
  box-shadow: 0 0 0 1px var(--el-color-primary) inset;
}

.stock-range-icon {
  color: #a8abb2;
  font-size: 14px;
  flex-shrink: 0;
}

.stock-range-input {
  flex: 1;
  min-width: 0;
  width: 84px;
  height: 100%;
  border: none;
  outline: none;
  background: transparent;
  font-size: 14px;
  color: var(--el-input-text-color);
  text-align: center;
  padding: 0;
}

.stock-range-input::placeholder {
  color: #a8abb2;
}

.stock-range-sep {
  color: #a8abb2;
  font-size: 13px;
  line-height: 1;
  flex-shrink: 0;
}

.stock-range-clear {
  color: #a8abb2;
  font-size: 14px;
  cursor: pointer;
  flex-shrink: 0;
}

.stock-range-clear:hover {
  color: #606266;
}

:deep(.filter-select .el-input__wrapper),
:deep(.premium-search .el-input__wrapper) {
  height: 32px !important;
  box-sizing: border-box;
  border-radius: var(--el-border-radius-base) !important;
}

/* 下拉框圆角与输入框一致（Element Plus 默认 4px，这里显式声明避免被局部样式覆盖） */
:deep(.filter-select .el-select__wrapper) {
  border-radius: var(--el-border-radius-base) !important;
}

.premium-search :deep(.el-input__wrapper) {
  box-shadow: 0 0 0 1px #e2e8f0 inset !important;
}

/* 表格样式 */
.table-wrapper-premium {
  margin-bottom: 20px;
}

:deep(.premium-table-header) {
  background-color: #f8fafc !important;
  color: #475569 !important;
  font-weight: 700 !important;
  text-transform: uppercase;
  font-size: 12px;
  letter-spacing: 0.05em;
  padding: 12px 0 !important;
}

/* ---------- 表头拖拽排序 ---------- */
/* 可拖动列：抓手光标 + 悬浮反馈，暗示「这里可以拖」 */
:deep(.premium-table-header.col-draggable) {
  cursor: grab;
  transition: background-color 0.15s, box-shadow 0.15s;
  user-select: none;
}

:deep(.premium-table-header.col-draggable:hover) {
  background-color: #eef2f7 !important;
  box-shadow: inset 0 -2px 0 #cbd5e1;
}

/* 拖动中的列自身淡化，让用户看清「正在搬哪一列」 */
:deep(.premium-table-header.col-draggable:active) {
  cursor: grabbing;
}

/* 放置目标：左侧竖线高亮，表示松手后会插到这个位置 */
:deep(.premium-table-header.col-drop-target) {
  background-color: #eff6ff !important;
  box-shadow: inset 3px 0 0 #3b82f6;
}

/* NO. 序号列：固定不可拖动 */
:deep(.premium-table-header.col-pinned) {
  cursor: default;
  user-select: none;
}

:deep(.premium-table-row) {
  transition: background-color 0.2s;
}

:deep(.premium-table-row:hover) {
  background-color: #f1f5f9 !important;
}

.index-badge {
  background: #f1f5f9;
  color: #64748b;
  padding: 2px 8px;
  border-radius: 6px;
  font-size: 11px;
  font-weight: 700;
  font-family: monospace;
}

.code-text {
  font-family: 'JetBrains Mono', 'Fira Code', monospace;
  background: #f1f5f9;
  padding: 2px 6px;
  border-radius: 4px;
  color: #334155;
  font-size: 13px;
  word-break: break-word;
}

/* SKU 复制按钮：悬停单元格时浮现 */
.sku-cell {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.copy-icon {
  cursor: pointer;
  color: #94a3b8;
  font-size: 14px;
  flex-shrink: 0;
  /* opacity: 0; */
  transition: opacity 0.2s, color 0.2s, transform 0.2s;
}

.sku-cell:hover .copy-icon {
  opacity: 1;
}

.copy-icon:hover {
  color: #3b82f6;
  transform: scale(1.15);
}

.warehouse-text {
  display: flex;
  align-items: center;
  gap: 4px;
  color: #475569;
  font-weight: 500;
}

/* 空仓库：SKU 在库里匹配不上，仓库列留空，用浅色 -
   与「有仓库」的深灰区分开，避免误以为是数据丢失 */
.warehouse-empty {
  color: #cbd5e1;
  font-weight: 500;
}

.stock-value {
  font-weight: 700;
  font-family: 'Inter', sans-serif;

  &.success { color: #10b981; }
  &.warning { color: #f59e0b; }
  &.danger { color: #ef4444; }
}

/* 可点击的单元格：悬停给出下划线与手型，提示「点开有详情」 */
.detail-trigger {
  cursor: pointer;
  border-bottom: 1px dashed transparent;
  transition: border-color 0.15s, opacity 0.15s;
   border-bottom-color: currentColor;
  opacity: 0.85;
}

.detail-trigger:hover {
  border-bottom-color: currentColor;
  opacity: 0.85;
}

/* ---------- 库存详情弹窗 ---------- */
/* 货架号：等宽字体，便于快速比对位置 */
.shelf-text {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: #334155;
}

/* 源表重复次数标记：有重复时用橙色提示，单行用灰色弱化 */
.detail-repeat {
  color: #f59e0b;
  font-weight: 600;
}
.detail-repeat-none {
  color: #94a3b8;
}

/* 详情接口请求期间的高度占位，防止弹窗从「空态」跳到「有数据」时高度抖一下 */
.detail-loading-placeholder {
  height: 120px;
}

/* ---------- 库龄分档面板（Shopee 仓内总库存） ---------- */
.age-panel {
  padding: 4px 2px;
}

.age-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

/* 一行一档：标签固定宽 → 条形占满中间 → 数量/占比右对齐，8 行天然对齐 */
.age-item {
  display: flex;
  align-items: center;
  gap: 10px;
}

.age-label {
  flex: 0 0 84px;
  font-size: 13px;
  color: #475569;
  font-variant-numeric: tabular-nums;
}

.age-bar-wrap {
  flex: 1 1 auto;
  height: 14px;
  background: #f1f5f9;
  border-radius: 7px;
  overflow: hidden;
}

/* 宽度按占比给，最窄 2px 保证 0.1% 的档也看得见位置 */
.age-bar {
  height: 100%;
  /* min-width: 2px; */
  border-radius: 7px;
  transition: width 0.35s ease;

  &.age-fresh { background: linear-gradient(90deg, #34d399, #10b981); }
  &.age-normal { background: linear-gradient(90deg, #60a5fa, #3b82f6); }
  &.age-warn { background: linear-gradient(90deg, #fbbf24, #f59e0b); }
  &.age-stale { background: linear-gradient(90deg, #fb923c, #f97316); }
  &.age-danger { background: linear-gradient(90deg, #f87171, #ef4444); }
}

.age-qty {
  flex: 0 0 72px;
  text-align: right;
  font-size: 13px;
  font-weight: 600;
  color: #1e293b;
  font-variant-numeric: tabular-nums;
}

.age-share {
  flex: 0 0 56px;
  text-align: right;
  font-size: 12px;
  color: #94a3b8;
  font-variant-numeric: tabular-nums;
}

/* 压货提示：>90 天橙色、>360 天红色，直接挂在仓内总库存那一行右侧 */
.age-warn-tip {
  margin-left: 12px;
  font-size: 12px;
  color: #f59e0b;
}

.age-danger-tip {
  margin-left: 12px;
  font-size: 12px;
  color: #ef4444;
}

.detail-dialog-head {
  padding: 12px 14px;
  margin-bottom: 14px;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
}

.detail-sku-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.detail-meta-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
  flex-wrap: wrap;
}

.detail-label {
  color: #94a3b8;
  font-size: 12px;
  flex-shrink: 0;
}

.detail-meta-text {
  color: #334155;
  font-size: 13px;
  font-weight: 500;
  word-break: break-all;
}

.detail-table {
  border: 1px solid #eef2f7;
  border-radius: 8px;
}

.detail-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

/* 批次汇总：批次数 / 在库量 / 最长存放天数 */
.detail-summary {
  color: #64748b;
  font-size: 14px;
  text-align: left;
}

/* 列头排序开关：文字 + 排序图标同行，右对齐贴合数值列 */
.sort-header {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  width: 100%;
}

/* 左对齐列的列头（入库时间等文本列），图标紧跟文字 */
.sort-header-left {
  justify-content: flex-start;
}

.sort-icon {
  font-size: 13px;
  color: #cbd5e1;
  cursor: pointer;
  transition: color 0.15s, transform 0.15s;
}

.sort-icon:hover {
  color: #3b82f6;
  transform: scale(1.15);
}

/* 已启用排序时图标高亮，便于一眼看出当前处于排序状态 */
.sort-icon.active {
  color: #3b82f6;
}

.time-text, .date-text {
  color: #94a3b8;
  font-size: 12px;
}

/* 备注列：文本 + 编辑图标；点击图标弹出编辑弹窗 */
.remark-cell {
  display: flex;
  align-items: center;
  gap: 6px;
}

.remark-text {
  color: #475569;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 编辑图标：默认浅灰不显眼，hover 变蓝放大提示可点 */
.remark-edit-icon {
  font-size: 15px;
  color: #cbd5e1;
  cursor: pointer;
  flex-shrink: 0;
  transition: color 0.15s, transform 0.15s;
}

.remark-edit-icon:hover {
  color: #3b82f6;
  transform: scale(1.18);
}

/* 责任人编辑弹窗 */
.owner-dialog-tip {
  margin-bottom: 10px;
  font-size: 12px;
  color: #94a3b8;
}

.owner-item-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.owner-item-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.owner-item-row .el-input {
  flex: 1;
}

.owner-remove-btn {
  flex-shrink: 0;
}

.owner-add-btn {
  margin-top: 10px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

/* 备注弹窗 SKU 信息行 */
.remark-dialog-sku {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 14px;
}

.remark-sku-label {
  font-size: 12px;
  font-weight: 700;
  color: #94a3b8;
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

/* 分页 */
.pagination-premium {
  display: flex;
  justify-content: flex-end;
  padding-top: 10px;
}

:deep(.el-pagination.is-background .el-pager li:not(.is-active)) {
  background-color: white;
  border: 1px solid #e2e8f0;
}

:deep(.el-pagination.is-background .el-pager li.is-active) {
  background-color: #3b82f6;
}
</style>

<!-- 全局样式：备注 tooltip 挂在 body 上，scoped 覆盖不到，必须非 scoped -->
<style lang="less">
.remark-tooltip {
  /* 限宽 + 强制换行：超长备注（含连续无空格文本）不再横向撑满整屏 */
  max-width: 360px !important;
  word-break: break-all;
  overflow-wrap: anywhere;
  line-height: 1.5;
  /* 限高滚动：极端超长备注不至于占满全屏，区域内滚动看全量 */
  max-height: 240px;
  overflow-y: auto;
}

.remark-tooltip .el-tooltip__content {
  max-height: 240px;
  overflow-y: auto;
}
</style>

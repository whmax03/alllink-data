<script setup lang="ts">
import { ref, onMounted, watch, computed } from 'vue'
import { queryApi, inventoryApi, type InventoryExportParams } from '../api'
import dayjs from 'dayjs'
import { Box, Ship, Location, Refresh, RefreshLeft, Search, CopyDocument, EditPen, Download, SortDown, SortUp, Sort } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import { i18n } from '../i18n'
import { useAuthStore } from '../stores/auth'

const t = i18n.t
const authStore = useAuthStore()

const loading = ref(false)
const inventory = ref<any[]>([])
const activeTab = ref('domestic')
const searchSku = ref('')
const currentPage = ref(1)
const pageSize = ref(20)
const total = ref(0)
const totalSkus = ref(0)
const totalStockCount = ref(0)
const warehouseCount = ref(0)

// 海外仓筛选条件
const selectedPlatform = ref('')
const selectedCountry = ref('')
const selectedWarehouseType = ref('')

// 国内仓平台筛选条件
const selectedDomesticPlatform = ref('')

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

// 国内仓平台选项（按 platform:xxx 权限码过滤；admin 恒全量）
// 两家公司各一套金蝶云账，平台编码即展示名：澳霖金蝶云 / 捷顺金蝶云
const domesticPlatformOptions = computed(() => [
  { label: '澳霖金蝶云', value: '澳霖金蝶云' },
  { label: '捷顺金蝶云', value: '捷顺金蝶云' },
].filter(opt => authStore.hasPerm(`platform:${opt.value}`)))

// 海外仓平台选项（按 platform:xxx 权限码过滤；admin 恒全量）
// 欧洲速派捷原挂在亚马逊下，现为独立平台（数据与权限独立）
const platformOptions = computed(() => [
  { label: '亚马逊', value: '亚马逊' },
  { label: '欧洲速派捷', value: '欧洲速派捷' },
  { label: 'eBay', value: 'eBay' },
  { label: 'Shopee & Lazada', value: 'Shopee' },
  { label: 'Tiktok', value: 'Tiktok' },
].filter(opt => authStore.hasPerm(`platform:${opt.value}`)))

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
  if (selectedPlatform.value && !opts.some(o => o.value === selectedPlatform.value)) {
    selectedPlatform.value = ''
  }
})
watch(domesticPlatformOptions, opts => {
  if (selectedDomesticPlatform.value && !opts.some(o => o.value === selectedDomesticPlatform.value)) {
    selectedDomesticPlatform.value = ''
  }
})

// 各平台对应的国家映射
const countryMap: Record<string, { label: string; value: string }[]> = {
  'eBay': [
    { label: '澳大利亚-AU', value: 'AU' },
    { label: '英国-UK', value: 'UK' },
  ],
  'Shopee': [
    { label: '菲律宾', value: '菲律宾' },
    { label: '马来西亚', value: '马来西亚' },
    { label: '泰国', value: '泰国' },
    { label: '印尼', value: '印度尼西亚' },
  ],
  'Tiktok': [
    { label: '马来西亚', value: '马来西亚' },
    { label: '泰国', value: '泰国' },
  ],
}

// 当前平台对应的国家列表（动态计算）
const countryOptions = computed(() => {
  return selectedPlatform.value ? (countryMap[selectedPlatform.value] || []) : []
})

// 仓库类型选项（仅亚马逊平台使用；派速捷德国 已独立为「欧洲速派捷」平台，不在此列）
const warehouseTypeOptions = [
  { label: '中邮英国', value: '中邮英国' },
  { label: '中邮德国', value: '中邮德国' },
  { label: 'VC海外仓德国站', value: 'VC海外仓德国站' },
  { label: '字米美国', value: '字米美国' },
  // { label: 'FBA德国', value: 'FBA德国' },
  { label: '字米前置转运仓美国', value: '字米前置转运仓美国' },
]

// 亚马逊平台：使用 warehouse_type 搜索
const isAmazon = computed(() => selectedPlatform.value === '亚马逊')

// 欧洲速派捷：独立平台，目录下只有「派速捷德国」一个仓，没有必要再让用户选仓库类型，
// 选中平台即查该平台全部库存（后端按 platform 过滤已经足够精准）
const isEuropeSpeedy = computed(() => selectedPlatform.value === '欧洲速派捷')

// 金蝶云平台（澳霖金蝶云 / 捷顺金蝶云）：独立平台，只有 platform 参数，无 warehouse_type / country
const KINGDEE_CLOUD_PLATFORMS = ['澳霖金蝶云', '捷顺金蝶云']
const isKingdee = computed(() => KINGDEE_CLOUD_PLATFORMS.includes(selectedPlatform.value))

// 是否需要显示仓库类型选择器（仅亚马逊）
const showWarehouseType = computed(() => isAmazon.value)

// 是否需要显示国家选择器（非仓库类型筛选平台、非金蝶，且已选平台）
const showCountry = computed(() => !showWarehouseType.value && !isKingdee.value && !!selectedPlatform.value && !isEuropeSpeedy.value)

// eBay 专属列（库龄 / 库龄段内最大库龄）：仅海外仓 + 选中 eBay 平台时展示。
// 数据直接取自行上被平铺的 raw_data（旧版表头没有这两列，显示 '-'）
const showEbayAge = computed(() => activeTab.value === 'overseas' && selectedPlatform.value === 'eBay')

// 中邮英国 / 中邮德国 专属：库龄列（亚马逊平台下展示；其他仓库行该列为 '-'）。
// 中邮英国的 raw_data 是「反复上架快照」合并行，库龄分段（如 31-60）比首行天数更有代表性，
// 所以优先显示 库龄分段，回退 库龄；中邮德国源表没有库龄字段，只能显示 '-'。
const showPostAge = computed(() => activeTab.value === 'overseas' && selectedPlatform.value === '亚马逊')

/** 中邮仓的库龄展示：库龄分段优先，回退库龄天数；都没有则 '-' */
function formatAge(row: any): string {
  const src = row?.raw_data || row || {}
  const bucket = Array.isArray(src.库龄分段) ? src.库龄分段.join('/') : src.库龄分段
  return String(row?.库龄 || bucket  || '') || '-'
}

// 欧洲速派捷专属：库龄列。raw_data 由读取器写入 库龄 / 库龄列表 / 最大库龄，
// 合并批次后取各批「最大库龄」（单批次时与 库龄 相同），单位是天。
const showSpeedyAge = computed(() => activeTab.value === 'overseas' && selectedPlatform.value === '欧洲速派捷')

/** 欧洲速派捷库龄：最大库龄优先（多批次取最旧），回退库龄；没有则 '-' */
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

async function loadInventory() {
  loading.value = true
  try {
    const params: any = {
      pageSize: pageSize.value,
      pageNo: currentPage.value,
      sku: searchSku.value || undefined,
      // 可用库存排序（服务端排序，整表生效；未选择时不传，后端默认最新导入在前）
      ...sortParams.value,
    }

    let res;
    if (activeTab.value === 'domestic') {
      // 国内仓：支持平台筛选（澳霖金蝶云 / 捷顺金蝶云）
      if (selectedDomesticPlatform.value) {
        params.platform = selectedDomesticPlatform.value
      }
      res = await queryApi.domesticInventory(params)
    } else {
      // 海外仓：根据平台类型传递不同筛选参数
      // 所有平台都传 platform；仅亚马逊额外支持 warehouse_type；
      // 其余平台（eBay / Shopee / Tiktok / 欧洲速派捷）额外支持 country
      if (selectedPlatform.value) {
        params.platform = selectedPlatform.value
      }
      if (showWarehouseType.value && selectedWarehouseType.value) {
        params.warehouse_type = selectedWarehouseType.value
      }
      if (showCountry.value && selectedCountry.value) {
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

// 重置：清空所有筛选条件后重新查询
function handleReset() {
  searchSku.value = ''
  selectedPlatform.value = ''
  selectedCountry.value = ''
  selectedWarehouseType.value = ''
  selectedDomesticPlatform.value = ''
  currentPage.value = 1
  loadInventory()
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
  if (text.length > 500) {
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

// 平台切换时：亚马逊清除 country 并使用 warehouse_type；金蝶云平台清除两者；其他清除 warehouse_type 并重置 country
watch(selectedPlatform, (newVal) => {
  if (newVal === '亚马逊') {
    selectedCountry.value = ''
  } else if (KINGDEE_CLOUD_PLATFORMS.includes(newVal)) {
    selectedCountry.value = ''
    selectedWarehouseType.value = ''
  } else {
    selectedWarehouseType.value = ''
    selectedCountry.value = '' // 不同平台国家列表不同，需重置
  }
  currentPage.value = 1
  loadInventory()
})

watch(selectedCountry, () => {
  currentPage.value = 1
  loadInventory()
})

watch(selectedWarehouseType, () => {
  currentPage.value = 1
  loadInventory()
})

watch(activeTab, () => {
  currentPage.value = 1
  loadInventory()
})

// 国内仓平台切换时重新加载
watch(selectedDomesticPlatform, () => {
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
  if (activeTab.value === 'domestic') {
    return {
      sku: searchSku.value || undefined,
      platform: selectedDomesticPlatform.value || undefined,
    }
  }
  return {
    sku: searchSku.value || undefined,
    platform: selectedPlatform.value || undefined,
    // 亚马逊用 warehouse_type（仓库类型）筛选，其余海外平台用 country；金蝶两者都不用
    warehouse_type: showWarehouseType.value ? (selectedWarehouseType.value || undefined) : undefined,
    country: showCountry.value ? (selectedCountry.value || undefined) : undefined,
  }
})

/** 筛选条件的中文描述，用于按钮 tooltip 与导出确认 */
const filterDesc = computed(() => {
  const parts: string[] = []
  const f = currentFilters.value
  if (f.sku) parts.push(`SKU: ${f.sku}`)
  if (f.platform) parts.push(`${t('inventory.platform')}: ${f.platform}`)
  if (f.warehouse_type) parts.push(`${t('inventory.warehouseType')}: ${f.warehouse_type}`)
  if (f.country) parts.push(`国家: ${f.country}`)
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

onMounted(loadInventory)
</script>

<template>
  <div class="inventory-container">
    <!-- 顶部标题栏 -->
    <div class="page-header-premium">
      <div class="header-left">
        <el-icon class="header-icon"><Box /></el-icon>
        <div class="header-text">
          <h1>{{ t('inventory.title') }}</h1>
        </div>
      </div>
    </div>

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
      <!-- 卡片头：右侧放导出 / 刷新 -->
      <template #header>
        <div class="search-card-header">
          <span class="search-card-title">{{ t('inventory.searchCondition') }}</span>
          <div class="header-actions">
            <!-- 导出：需 data:export 权限；下拉区分「当前筛选结果」与「全量」 -->
            <el-dropdown
              v-if="canExport"
              trigger="click"
              :disabled="exportLoading"
              @command="handleExport"
            >
              <el-button type="success" :icon="Download" :loading="exportLoading" plain>
                {{ t('inventory.export') }}
              </el-button>
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item command="filtered" :disabled="!hasFilter">
                    <span class="export-item">{{ t('inventory.exportFiltered') }}</span>
                    <span class="export-item-hint">
                      {{ hasFilter ? t('inventory.exportCurrentHint').replace('{cond}', filterDesc) : t('inventory.exportNoFilter') }}
                    </span>
                  </el-dropdown-item>
                  <el-dropdown-item command="all" divided>
                    <span class="export-item">{{ t('inventory.exportAll') }}</span>
                    <span class="export-item-hint">{{ t('inventory.exportAllHint') }}</span>
                  </el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
            <el-button type="primary" :icon="Refresh" @click="loadInventory" :loading="loading" plain>
              {{ t('inventory.refresh') }}
            </el-button>
          </div>
        </div>
      </template>
      <div class="search-bar">
        <!-- 左侧：筛选条件 + SKU 输入（输入框不再内嵌按钮，按钮统一放右侧） -->
        <div class="search-fields">
          <template v-if="activeTab === 'domestic'">
            <el-select
              v-model="selectedDomesticPlatform"
              :placeholder="t('inventory.selectPlatform')"
              clearable
              class="filter-select"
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
            <!-- 平台选择 -->
            <el-select
              v-model="selectedPlatform"
              :placeholder="t('inventory.selectPlatform')"
              clearable
              class="filter-select"
            >
              <el-option
                v-for="opt in platformOptions"
                :key="opt.value"
                :label="opt.label"
                :value="opt.value"
              />
            </el-select>

            <!-- 亚马逊平台：显示 warehouse_type 筛选 -->
            <el-select
              v-if="showWarehouseType"
              v-model="selectedWarehouseType"
              :placeholder="t('inventory.warehouseType')"
              clearable
              class="filter-select"
            >
              <el-option
                v-for="opt in warehouseTypeOptions"
                :key="opt.value"
                :label="opt.label"
                :value="opt.value"
              />
            </el-select>

            <!-- 非亚马逊非金蝶平台：显示 country 筛选 -->
            <el-select
              v-else-if="showCountry"
              v-model="selectedCountry"
              placeholder="选择国家"
              clearable
              class="filter-select"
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
        </div>

        <!-- 右侧：搜索 / 重置 按钮（独立放在最右） -->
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
      <div class="table-wrapper-premium">
        
        <!-- 海外仓表格 -->
        <el-table
          :data="inventory"
          v-loading="loading"
          style="width: 100%"
          height="calc(100vh - 460px)"
          row-class-name="premium-table-row"
          header-cell-class-name="premium-table-header"
        >
          <el-table-column label="NO." min-width="70" align="center">
            <template #default="{ $index }">
              <span class="index-badge">{{ (currentPage - 1) * pageSize + $index + 1 }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="original_sku" :label="t('inventory.skuCode')" min-width="150">
            <template #default="{ row }">
              <div class="sku-cell" :title="row.original_sku || row.sku">
                <code class="code-text">{{ row.original_sku || row.sku }}</code>
                <el-icon class="copy-icon" :title="t('inventory.copy')" @click="copySku(row.original_sku || row.sku)">
                  <CopyDocument />
                </el-icon>
              </div>
            </template>
          </el-table-column>
          <el-table-column v-if="activeTab === 'domestic'"  prop="original_sku1" :label="t('inventory.trackingNo')" min-width="150">
            <template #default="{ row }">
              <div >{{ row.计划跟踪号 || '-' }}</div>
            </template>
          </el-table-column>
          <el-table-column prop="warehouse_name" :label="t('inventory.warehouseType')" min-width="150">
            <template #default="{ row }">
              <!-- 空仓库：Shopee 印尼源表没有仓库列，SKU 在库里匹配不上时后端把仓库置空 -->
              <span v-if="row.is_warehouse_empty || !row.warehouse?.code" class="warehouse-empty">-</span>
              <span v-else class="warehouse-text"><el-icon><Ship /></el-icon> {{ row.warehouse.code }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="warehouse_type" :label="t('inventory.platform')" min-width="120" align="center">
            <template #default="{ row }">
              <el-tag v-if="row.warehouse?.platform" size="small" effect="plain">{{ row.warehouse.platform }}</el-tag>
              <span v-else>-</span>
            </template>
          </el-table-column>
          <el-table-column prop="unified_sku" :label="t('inventory.productName')" min-width="150" show-overflow-tooltip >
            <template #default="{ row }">
              {{ row.unified_sku || row.产品标题 || row.name_cn || '-' }}
            </template>
          </el-table-column>
           <el-table-column prop="unified_sku" :label="t('inventory.barcode')" min-width="150" show-overflow-tooltip >
            <template #default="{ row }">
              {{ row.产品条码 || row.条码 || row.spec || '-' }}
            </template>
          </el-table-column>
          <el-table-column :label="t('inventory.available')" min-width="100" align="right">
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
          <el-table-column v-if="showEbayAge" prop="库龄" :label="t('inventory.ebayAgeBucket')" min-width="130" align="center">
            <template #default="{ row }">
              <span>{{ row.库龄 || '-' }}</span>
            </template>
          </el-table-column>
          <el-table-column v-if="showEbayAge" prop="库龄段内最大库龄" :label="t('inventory.ebayAgeMax')" min-width="150" align="center">
            <template #default="{ row }">
              <span>{{ row.库龄段内最大库龄 || '-' }}</span>
            </template>
          </el-table-column>
          <!-- 亚马逊中邮英国/中邮德国：库龄（raw_data.库龄分段 优先，回退 库龄 天数；中邮德国源表无该列，显示 '-'） -->
          <el-table-column v-if="showPostAge" prop="库龄" :label="t('inventory.ebayAgeBucket')" min-width="130" align="center">
            <template #default="{ row }">
              <span>{{ formatAge(row) }}</span>
            </template>
          </el-table-column>
          <!-- 欧洲速派捷：库龄（raw_data.最大库龄，天；单批次时等于库龄） -->
          <el-table-column v-if="showSpeedyAge" prop="库龄" :label="t('inventory.ageDays')" min-width="110" align="center">
            <template #default="{ row }">
              <span>{{ speedyAgeOf(row) }}</span>
            </template>
          </el-table-column>
          <!-- <el-table-column prop="in_transit_qty" label="在途库存" min-width="100" align="right">
            <template #default="{ row }">
              <span style="color: #94a3b8">{{ row.in_transit_qty || 0 }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="reserved_qty" label="预留库存" min-width="100" align="right">
            <template #default="{ row }">
              <span style="color: #f59e0b">{{ row.reserved_qty || 0 }}</span>
            </template>
          </el-table-column> -->
          <!-- 单位：仅国内仓展示；海外仓各平台源表没有稳定的单位字段，不再展示 -->
          <el-table-column v-if="activeTab === 'domestic'" prop="stock_unit" :label="t('inventory.unit')" min-width="120" align="center">
             <template #default="{ row }">
               <span >{{ row.stock_unit || row.产品单位 || row.库存主单位 || '-' }}</span>
             </template>
          </el-table-column>
          <!-- 海外仓专属：责任人（来自责任人对应关系 Excel，经 sku_owner_map 回填，多人用+连接） -->
          <el-table-column v-if="activeTab === 'overseas'" prop="owner" :label="t('inventory.owner')" min-width="140" show-overflow-tooltip>
            <template #default="{ row }">
              {{ row.owner || '-' }}
            </template>
          </el-table-column>
          <!-- 备注：点击编辑图标弹出弹窗编辑；重新导入时按 仓库+SKU 相同自动保留 -->
          <el-table-column prop="remark" :label="t('inventory.remark')" min-width="200">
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
          <el-table-column :label="t('inventory.importedAt')" min-width="170">
            <template #default="{ row }">
              <span class="time-text">{{ row.imported_at ? dayjs(row.imported_at).format('YYYY-MM-DD HH:mm:ss') : '-' }}</span>
            </template>
          </el-table-column>
          <!-- 入库时间：后端字段尚未提供，先占位显示 '-'；字段就绪后把 inbound_at 换成本字段即可 -->
          <el-table-column prop="inbound_at" :label="t('inventory.inboundAt')" min-width="170">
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

    <!-- 编辑备注弹窗 -->
    <el-dialog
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
        maxlength="500"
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

<style scoped>
.inventory-container {
  padding: 24px;
  background-color: #f8fafc;
  min-height: 100vh;
}

/* 顶部标题栏设计 */
.page-header-premium {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 24px;
}

.header-left {
  display: flex;
  align-items: center;
  gap: 16px;
}

.header-icon {
  font-size: 32px;
  color: #3b82f6;
  background: #eff6ff;
  padding: 12px;
  border-radius: 12px;
  box-shadow: 0 4px 6px -1px rgba(59, 130, 246, 0.1);
}

.header-text h1 {
  margin: 0;
  font-size: 24px;
  font-weight: 700;
  color: #1e293b;
  letter-spacing: -0.5px;
}

.header-text p {
  margin: 4px 0 0;
  font-size: 14px;
  color: #64748b;
}

/* 顶部操作区：导出下拉 + 刷新并排 */
.header-right {
  display: flex;
  align-items: center;
  gap: 12px;
}

/* 导出下拉项：主标题 + 灰色说明两行，说明当前导出范围 */
.export-item {
  display: block;
  font-weight: 600;
  color: #1e293b;
  line-height: 1.4;
}

.export-item-hint {
  display: block;
  font-size: 11px;
  color: #94a3b8;
  max-width: 260px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: 1.4;
}

/* 统计卡片设计 */
.stats-row {
  margin-bottom: 24px;
}

.stat-card {
  background: white;
  border-radius: 16px;
  padding: 20px;
  display: flex;
  align-items: center;
  gap: 20px;
  box-shadow: 0 1px 3px 0 rgba(0, 0, 0, 0.05);
  transition: transform 0.2s, box-shadow 0.2s;
}

.stat-card:hover {
  transform: translateY(-2px);
  box-shadow: 0 10px 15px -3px rgba(0, 0, 0, 0.05);
}

.stat-icon-wrapper {
  width: 56px;
  height: 56px;
  border-radius: 14px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 24px;
}

.stat-icon-wrapper.blue { background: #eff6ff; color: #3b82f6; }
.stat-icon-wrapper.orange { background: #fff7ed; color: #f97316; }
.stat-icon-wrapper.green { background: #f0fdf4; color: #22c55e; }

.stat-info {
  display: flex;
  flex-direction: column;
}

.stat-label {
  font-size: 13px;
  font-weight: 500;
  color: #94a3b8;
  margin-bottom: 4px;
}

.stat-value {
  font-size: 24px;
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
}

.stock-value.success { color: #10b981; }
.stock-value.warning { color: #f59e0b; }
.stock-value.danger { color: #ef4444; }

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
}
.age-fresh {
  background: linear-gradient(90deg, #34d399, #10b981);
}
.age-normal {
  background: linear-gradient(90deg, #60a5fa, #3b82f6);
}
.age-warn {
  background: linear-gradient(90deg, #fbbf24, #f59e0b);
}
.age-stale {
  background: linear-gradient(90deg, #fb923c, #f97316);
}
.age-danger {
  background: linear-gradient(90deg, #f87171, #ef4444);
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
<style>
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

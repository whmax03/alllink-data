<script setup lang="ts">
import { ref, computed, onMounted, nextTick } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus'
import type { ElTree } from 'element-plus'
import { Key, Checked } from '@element-plus/icons-vue'
import { rbacApi } from '../api'
import { useAuthStore } from '../stores/auth'
import { i18n } from '../i18n'

const t = i18n.t
const authStore = useAuthStore()
const route = useRoute()

const loading = ref(false)
const saving = ref(false)

interface RoleItem {
  id: number
  name: string
  code: string
  description?: string
  permissions: Array<{ id: number; name: string; code: string; type: string }>
}

const roles = ref<RoleItem[]>([])
const selectedRoleCode = ref('')
const treeRef = ref<InstanceType<typeof ElTree>>()

// ---------- 权限树结构（展示层结构，节点 code 对应后端权限码） ----------
// 树的层级：模块 → 子功能 → 细粒度权限（页面/Tab/操作/平台）
// 组节点（有 children 且无 code）是纯展示容器，不对应后端权限码
// 节点显示名全部走 i18n 硬编码（与后端种子名同义），树即时渲染、不依赖权限列表接口
interface TreeNode {
  key: string          // 树节点唯一 key（组节点用 'group:xxx'，叶子用权限码）
  label: string        // 显示名（i18n，跟随中英文切换）
  code?: string        // 叶子节点对应的后端权限码；组节点无
  children?: TreeNode[]
}

function permName(code: string): string {
  return t(`perms.node.${code}`)
}

/** 权限树（结构在前端定义，节点名走 i18n 跟随中英文切换；code 对应后端权限码） */
const permTree = computed<TreeNode[]>(() => [
  {
    key: 'group:inventory',
    label: t('nav.inventory'),
    children: [
      {
        key: 'page:inventory',
        label: permName('page:inventory'),
        code: 'page:inventory',
        children: [
          {
            key: 'tab:domestic',
            label: permName('tab:domestic'),
            code: 'tab:domestic',
            children: [
              { key: 'platform:澳霖金蝶云', label: permName('platform:澳霖金蝶云'), code: 'platform:澳霖金蝶云' },
              { key: 'platform:捷顺金蝶云', label: permName('platform:捷顺金蝶云'), code: 'platform:捷顺金蝶云' },
              // 导出权限：与「查看」分开，勾了才看得到并调得动国内仓导出
              { key: 'export:domestic', label: t('inventory.export'), code: 'export:domestic' },
            ],
          },
          {
            key: 'tab:overseas',
            label: permName('tab:overseas'),
            code: 'tab:overseas',
            children: [
              // 各平台为容器节点（勾平台 = 授权整平台）；子权限 = 平台下具体数据中心/国家
              // 子权限编码 platform:<平台>:<子>，与后端 permissions_catalog 一致，
              // 数据隔离按「平台级 OR 子权限解析出的仓库 id」两级生效（get_visible_scope）
              {
                key: 'platform:亚马逊',
                label: permName('platform:亚马逊'),
                code: 'platform:亚马逊',
                children: [
                  { key: 'platform:亚马逊:中邮英国', label: permName('platform:亚马逊:中邮英国'), code: 'platform:亚马逊:中邮英国' },
                  { key: 'platform:亚马逊:中邮德国', label: permName('platform:亚马逊:中邮德国'), code: 'platform:亚马逊:中邮德国' },
                  { key: 'platform:亚马逊:VC海外仓德国站', label: permName('platform:亚马逊:VC海外仓德国站'), code: 'platform:亚马逊:VC海外仓德国站' },
                  { key: 'platform:亚马逊:字米美国', label: permName('platform:亚马逊:字米美国'), code: 'platform:亚马逊:字米美国' },
                  { key: 'platform:亚马逊:字米前置转运仓美国', label: permName('platform:亚马逊:字米前置转运仓美国'), code: 'platform:亚马逊:字米前置转运仓美国' },
                  { key: 'platform:亚马逊:速派捷德国', label: permName('platform:亚马逊:速派捷德国'), code: 'platform:亚马逊:速派捷德国' },
                ],
              },
              {
                key: 'platform:eBay',
                label: permName('platform:eBay'),
                code: 'platform:eBay',
                children: [
                  { key: 'platform:eBay:澳大利亚-AU', label: permName('platform:eBay:澳大利亚-AU'), code: 'platform:eBay:澳大利亚-AU' },
                  { key: 'platform:eBay:英国-UK', label: permName('platform:eBay:英国-UK'), code: 'platform:eBay:英国-UK' },
                ],
              },
              {
                key: 'platform:Shopee',
                label: permName('platform:Shopee'),
                code: 'platform:Shopee',
                children: [
                  { key: 'platform:Shopee:菲律宾', label: permName('platform:Shopee:菲律宾'), code: 'platform:Shopee:菲律宾' },
                  { key: 'platform:Shopee:马来西亚', label: permName('platform:Shopee:马来西亚'), code: 'platform:Shopee:马来西亚' },
                  { key: 'platform:Shopee:泰国', label: permName('platform:Shopee:泰国'), code: 'platform:Shopee:泰国' },
                  { key: 'platform:Shopee:印尼', label: permName('platform:Shopee:印尼'), code: 'platform:Shopee:印尼' },
                ],
              },
              {
                key: 'platform:Tiktok',
                label: permName('platform:Tiktok'),
                code: 'platform:Tiktok',
                children: [
                  { key: 'platform:Tiktok:马来西亚', label: permName('platform:Tiktok:马来西亚'), code: 'platform:Tiktok:马来西亚' },
                  { key: 'platform:Tiktok:泰国', label: permName('platform:Tiktok:泰国'), code: 'platform:Tiktok:泰国' },
                  { key: 'platform:Tiktok:印尼', label: permName('platform:Tiktok:印尼'), code: 'platform:Tiktok:印尼' },
                ],
              },
              // 导出权限：与「查看」分开，勾了才看得到并调得动海外仓导出
              { key: 'export:overseas', label: t('inventory.export'), code: 'export:overseas' },
            ],
          },
        ],
      },
    ],
  },
  // {
  //   key: 'group:basic',
  //   label: t('nav.basic'),
  //   children: [
  //     {
  //       key: 'group:users',
  //       label: t('nav.users'),
//       children: [
  //         { key: 'page:users', label: permName('page:users'), code: 'page:users' },
  //         { key: 'action:users:create', label: permName('action:users:create'), code: 'action:users:create' },
  //         { key: 'action:users:reset_password', label: permName('action:users:reset_password'), code: 'action:users:reset_password' },
  //         { key: 'action:users:delete', label: permName('action:users:delete'), code: 'action:users:delete' },
  //       ],
  //     },
  //     {
  //       key: 'group:rbac',
  //       label: t('nav.permissions'),
  //       children: [
  //         { key: 'page:rbac', label: permName('page:rbac'), code: 'page:rbac' },
  //       ],
  //     },
  //   ],
  // },
])

/** 树上出现过的全部权限码（含带 children 的非叶子节点，如 tab:* 的 key 即权限码） */
const treeKnownCodes = computed<string[]>(() => {
  const codes: string[] = []
  const walk = (nodes: TreeNode[]) => {
    for (const n of nodes) {
      if (n.children) walk(n.children)
      if (n.code) codes.push(n.code)
    }
  }
  walk(permTree.value)
  return codes
})

/**
 * 权限码 → 祖先链权限码映射（近 → 远）
 * 例：platform:亚马逊 → ['tab:overseas', 'page:inventory']
 * 组容器节点（group:*）无 code，天然不参与继承
 */
const parentCodeMap = computed<Record<string, string[]>>(() => {
  const map: Record<string, string[]> = {}
  const walk = (nodes: TreeNode[], ancestors: string[]) => {
    for (const n of nodes) {
      if (n.code) map[n.code] = [...ancestors]
      const nextAncestors = n.code ? [n.code, ...ancestors] : ancestors
      if (n.children) walk(n.children, nextAncestors)
    }
  }
  walk(permTree.value, [])
  return map
})

/**
 * 权限码 → 自身 + 全部祖先权限码（含自己）
 * 勾选任一节点时，其上游父级权限会一并带上，避免「只给了子权限、父级页面/Tab 进不去」
 */
const ancestorCodesOf = computed<Record<string, string[]>>(() => {
  const map: Record<string, string[]> = {}
  for (const [code, parents] of Object.entries(parentCodeMap.value)) {
    map[code] = [code, ...parents]
  }
  return map
})

/** 树上叶子权限码（无 children 的节点；tab:* 容器码不在此列）——回显专用 */
const treeLeafCodes = computed<string[]>(() => {
  const codes: string[] = []
  const walk = (nodes: TreeNode[]) => {
    for (const n of nodes) {
      if (n.children) walk(n.children)
      else if (n.code) codes.push(n.code)
    }
  }
  walk(permTree.value)
  return codes
})

const selectedRole = computed(() =>
  roles.value.find(r => r.code === selectedRoleCode.value) || null
)

/** admin 角色拥有全部权限，禁止修改：选中 admin 时树只读、保存禁用 */
const isReadonlyAdmin = computed(() => selectedRole.value?.code === 'admin')

// 加载时该角色已有的权限码（保存时保留树上未展示的权限，如 data:*）
const roleInitialCodes = ref<string[]>([])

/**
 * 初始权限码（树上部分）的比对口径。
 * dirty 比对必须与保存/回显同一口径，否则一进页面就误判「有未保存修改」。
 * 与 applyRoleSelection 回显规则一致：
 *   - 叶子码 / 级联父码 / tab、page 壳码原样保留
 *   - 两段平台码且角色无该平台任何子码（历史「整平台」授权形态）→ 展开为全部子码
 *   - tab:/page: 容器壳不展开（勾选态由子节点自然汇总），否则半选壳码也会被展开成全量子权限
 * 最后做祖先链补全（勾子即勾父），与 getCurrentCheckedCodes 的祖先补全对齐。
 */
const initialTreeCodes = computed<string[]>(() => {
  const onTree = roleInitialCodes.value.filter(code => treeKnownCodes.value.includes(code))
  const expanded = new Set<string>()
  for (const code of onTree) {
    expanded.add(code)
    if (code.startsWith('platform:') && !treeLeafCodes.value.includes(code)
        && !isCascadeParentCode(code, roleInitialCodes.value)) {
      const node = findTreeNode(permTree.value, code)
      if (node?.children) collectLeafCodes(node.children, expanded)
    }
  }
  const withAncestors = [...expanded].flatMap(code => ancestorCodesOf.value[code] || [code])
  return [...new Set(withAncestors)]
})

/** 在权限树里按 code 找节点 */
function findTreeNode(nodes: TreeNode[], code: string): TreeNode | null {
  for (const n of nodes) {
    if (n.code === code) return n
    if (n.children) {
      const hit = findTreeNode(n.children, code)
      if (hit) return hit
    }
  }
  return null
}

/** 两段平台码是否只是级联父码（角色同时持有该平台的三段子码时，父码不代表整平台授权） */
function isCascadeParentCode(code: string, codes: string[]): boolean {
  return codes.some(c => c.startsWith(`${code}:`))
}

/** 收集节点树下的全部叶子权限码（含嵌套子树） */
function collectLeafCodes(nodes: TreeNode[], into: Set<string>) {
  for (const c of nodes) {
    if (c.children) collectLeafCodes(c.children, into)
    else if (c.code) into.add(c.code)
  }
}

// 是否有未保存修改（比对树上勾选权限码集合 vs 初始树上权限码集合，同一继承口径）
const dirty = computed(() => {
  const current = getCurrentCheckedCodes().sort().join('|')
  const initial = [...initialTreeCodes.value].sort().join('|')
  return current !== initial
})

/**
 * 从 el-tree 取当前勾选的权限码：
 * - 全选节点：含非叶子（勾「国内仓Tab」时 tab:domestic + 平台码一并收上）
 * - 半选节点分两类处理（el-tree 勾任一子节点时父级就是半选）：
 *   · tab:* / page:* 容器的半选 → 计入（部分勾选平台时保留 tab 权限，父级页面能进）
 *   · 平台节点（platform:*）的半选 → **不计入**：半选只说明「勾了部分子权限」，
 *     不代表整平台授权；若计入，后端按平台级放行全平台数据，子权限形同虚设
 * - 勾选任一子节点时，自动补齐其全部祖先权限码（如勾 platform:亚马逊 → 带上
 *   tab:overseas 与 page:inventory），避免「只有子权限、父级页面/Tab 进不去」
 * - 组容器（group:*）无 code 自然被过滤
 */
function getCurrentCheckedCodes(): string[] {
  if (!treeRef.value) return []
  const checked = (treeRef.value.getCheckedNodes(false) as TreeNode[]).map(n => n.code)
  const half = (treeRef.value.getHalfCheckedNodes() as TreeNode[])
    .map(n => n.code)
    .filter(code => !!code && !String(code).startsWith('platform:'))
  const picked = [...checked, ...half].filter(Boolean) as string[]

  // 展开为「自身 + 祖先链」
  const withAncestors = picked.flatMap(code => ancestorCodesOf.value[code] || [code])
  return [...new Set(withAncestors)]
}

async function loadRoles(keepSelection = true) {
  // 拉全量（角色数量小，下拉/树需要完整清单；pageSize 默认 100 同全量）
  const { data } = await rbacApi.roles({ pageNo: 1, pageSize: 100 })
  if (data.code === 200) {
    // 先过滤code是admin的，admin的权限是全局权限，不展示在角色列表
    roles.value = (data.data?.list || []).filter((r: any) => r.code !== 'admin')
    if (keepSelection && selectedRoleCode.value && roles.value.some(r => r.code === selectedRoleCode.value)) {
      applyRoleSelection(selectedRoleCode.value)
    } else if (roles.value.length > 0) {
      selectedRoleCode.value = roles.value[0].code
      applyRoleSelection(selectedRoleCode.value)
    } else {
      selectedRoleCode.value = ''
    }
  } else {
    ElMessage.error(data.message || t('perms.loadFailed'))
  }
}

/**
 * 回显时的「精确置位」：把节点标记为勾选，但**不向下级联**子节点。
 *
 * el-tree 的 setChecked(key, checked, deep) 在非严格模式下会级联；
 * 而 check-strictly 是 prop，靠 watch 异步同步到 store，同一 tick 内改它并不可靠。
 * 这里直接调节点自身的 setChecked(value, deep=false, recursion=false)：
 * - deep=false → 不动子节点（兄弟平台不会被误勾）
 * - recursion=false → 不触发父链重算（父级勾选状态由叶子自行汇总）
 */
function setCheckedExact(key: string) {
  const tree = treeRef.value as any
  const node = tree?.store?.getNode?.(key)
  if (!node) return false
  // 已经是「全选」时无需再动（避免把已正确的父级改成半选）
  if (node.checked && !node.indeterminate) return true
  node.setChecked(true, false, false)
  return true
}

/** 选中角色变化：把角色的权限码设置到树勾选（等树渲染完成后同步），并查询权限详情 */
async function applyRoleSelection(_code: string) {
  const role = roles.value.find(r => r.code === selectedRoleCode.value)
  roleInitialCodes.value = (role?.permissions || []).map(p => p.code)
  await nextTick()
  if (!treeRef.value) return
  treeRef.value.setCheckedKeys([])
  // 回显勾叶子码：tab:* / page:* 容器码不传，由 el-tree 依据子节点勾选自动呈现半选/全选。
  // 若把容器码传给 setCheckedKeys，非严格模式会向下级联勾选全部平台子节点
  // （保存后其他平台也自动勾上的根因，且再点保存会把全量平台写进数据库）。
  // 两段平台码（platform:亚马逊，勾任一子级时级联入库的父路径码）分两种：
  //   - 角色同时持有该平台的三段子码 → 父码只是级联路径，不展开（树上只勾实际子码）
  //   - 角色只有两段码、没有任何子码（历史「整平台」授权形态）→ 展开为全部子码，
  //     树上呈现整平台全选，与保存口径（勾平台节点 = 全部子码入库）衔接
  const leafCodes = new Set<string>()
  for (const code of roleInitialCodes.value) {
    if (treeLeafCodes.value.includes(code)) {
      leafCodes.add(code) // 子权限 / 导出 / 叶子平台（澳霖金蝶云等）
      continue
    }
    if (code.startsWith('platform:') && !isCascadeParentCode(code, roleInitialCodes.value)) {
      const node = findTreeNode(permTree.value, code)
      if (node?.children) collectLeafCodes(node.children, leafCodes)
    }
  }
  treeRef.value.setCheckedKeys([...leafCodes])

  // 历史脏数据补偿：角色「有平台权限、却没有父级 tab/page 权限」时，
  // 树上的父级只会呈现半选（视觉上像已授权，实际后端没有），
  // 这里把缺失的祖先权限精确补勾，保证「勾子即勾父」的口径前后一致。
  const orphanParents: string[] = []
  for (const code of roleInitialCodes.value.filter(code => treeKnownCodes.value.includes(code))) {
    for (const parent of parentCodeMap.value[code] || []) {
      if (!roleInitialCodes.value.includes(parent)) orphanParents.push(parent)
    }
  }
  for (const key of new Set(orphanParents)) setCheckedExact(key)

  // 同步查询该角色的权限详情（详情面板渲染）
  loadRoleDetail()
}

// ---------- 权限详情面板（选中角色时查询并渲染） ----------
interface RoleDetail {
  id: number
  name: string
  code: string
  description?: string
  is_admin: boolean
  permissions: Array<{ id: number; name: string; code: string; type: string }>
}

const detailLoading = ref(false)
const roleDetail = ref<RoleDetail | null>(null)

async function loadRoleDetail() {
  const role = roles.value.find(r => r.code === selectedRoleCode.value)
  if (!role) {
    roleDetail.value = null
    return
  }
  detailLoading.value = true
  try {
    const { data } = await rbacApi.rolePermissionDetail(role.id)
    if (data.code === 200) {
      roleDetail.value = data.data || null
    } else {
      ElMessage.error(data.message || t('perms.loadFailed'))
    }
  } catch (e: any) {
    ElMessage.error(e.response?.data?.message || t('perms.loadFailed'))
  } finally {
    detailLoading.value = false
  }
}

function handleRoleChange(code: string) {
  selectedRoleCode.value = code
  applyRoleSelection(code)
}

async function handleSave() {
  if (!selectedRole.value) return
  if (isReadonlyAdmin.value) return // admin 角色禁止修改权限
  saving.value = true
  try {
    // 提交的权限 = 树上勾选/半选的权限码（含 tab:*，半选保留防覆盖式保存丢 Tab 权限）
    // ∪ 该角色已有但树上未展示的权限（如 data:*，避免覆盖式保存悄悄清掉）
    const preserved = roleInitialCodes.value.filter(code => !treeKnownCodes.value.includes(code))
    const merged = [...new Set([...getCurrentCheckedCodes(), ...preserved])]

    const { data } = await rbacApi.assignPermissions({
      role_code: selectedRole.value.code,
      permission_codes: merged,
    })
    if (data.code === 200) {
      ElMessage.success(t('perms.saved'))
      // 同步当前登录态：若当前账号绑定了被改角色，roles/permissions 立即生效（菜单/Tab/按钮显隐响应）
      await authStore.refreshLoginState()
      await loadRoles()
    } else {
      ElMessage.error(data.message || t('perms.saveFailed'))
    }
  } catch (e: any) {
    ElMessage.error(e.response?.data?.message || t('perms.saveFailed'))
  } finally {
    saving.value = false
  }
}

onMounted(async () => {
  loading.value = true
      console.log('authStore-->', authStore)

  try {
    // 只拉角色列表（树节点名走 i18n 硬编码，不再依赖权限列表接口，树即时渲染）
    await loadRoles(false)
    // 角色管理页点击角色名称跳转：携带 roleCode 参数时选中对应角色
    // （loadRoles(false) 已默认选第一个角色，此处覆盖为指定角色；角色不存在则保持默认）
    const roleCode = route.query.roleCode as string | undefined
    if (roleCode && roles.value.some(r => r.code === roleCode) && selectedRoleCode.value !== roleCode) {
      handleRoleChange(roleCode)
    }
  } catch (e: any) {
    ElMessage.error(e.response?.data?.message || t('perms.loadFailed'))
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <div class="perms-container" v-loading="loading">
    <!-- 顶部标题栏 -->
    <div class="page-header-premium">
      <div class="header-left">
        <el-icon class="header-icon"><Key /></el-icon>
        <div class="header-text">
          <h1>{{ t('perms.title') }}</h1>
        </div>
      </div>
    </div>


    <!-- 主体内容卡片 -->
    <el-card class="main-content-card" shadow="never">
      <!-- 角色选择器 -->
      <div class="role-selector">
        <span class="role-selector-label">{{ t('perms.selectRole') }}</span>
        <el-radio-group
          v-if="roles.length"
          :model-value="selectedRoleCode"
          @update:model-value="handleRoleChange"
        >
          <el-radio-button
            v-for="role in roles"
            :key="role.code"
            :value="role.code"
          >
            {{ role.name }}
          </el-radio-button>
        </el-radio-group>
        <span v-else class="role-empty">{{ t('perms.noRole') }}</span>
      </div>

      <!-- 角色说明（admin 只读提示） -->
      <el-alert
        v-if="isReadonlyAdmin"
        :title="t('perms.adminNote')"
        type="info"
        :closable="false"
        class="role-note"
      />

      <!-- 权限树（admin 选中时只读禁用：勾选框置灰、树背景变淡） -->
      <div class="perm-tree-section">
        <div class="perm-tree-header">
          <span class="tree-title">{{ t('perms.treeTitle') }}</span>
          <!-- <span class="tree-hint">{{ t('perms.treeHint') }}</span> -->
        </div>
        <el-tree
          ref="treeRef"
          :data="permTree"
          node-key="key"
          show-checkbox
          default-expand-all
          :expand-on-click-node="false"
          :check-strictly="false"
          :class="['perm-tree', { 'is-readonly': isReadonlyAdmin }]"
          :props="{ disabled: () => isReadonlyAdmin }"
        >
          <template #default="{ data }">
            <div class="tree-node">
              <span class="node-label" :class="{ 'is-group': !data.code }">{{ data.label }}</span>
              <span v-if="data.code" class="node-code">{{ data.code }}</span>
            </div>
          </template>
        </el-tree>
      </div>
    </el-card>

    <!-- 底部固定操作栏：保存配置 -->
    <div class="footer-action-bar">
      <div class="footer-action-inner">
        <el-tag v-if="dirty" type="warning" size="small" effect="plain" class="dirty-tag">
          {{ t('perms.unsavedHint') }}
        </el-tag>
        <el-button
          type="primary"
          :icon="Checked"
          :loading="saving"
          :disabled="!dirty || !selectedRole || isReadonlyAdmin"
          plain
          round
          @click="handleSave"
        >
          {{ t('perms.save') }}
        </el-button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.perms-container {
  padding: 24px;
  padding-bottom: 88px; /* 预留底部固定操作栏高度，避免遮挡树底部 */
  background-color: #f8fafc;
  min-height: 100vh;
}

/* 顶部标题栏（与账号/库存页同款） */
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

.header-right {
  display: flex;
  align-items: center;
  gap: 12px;
}

/* 底部固定操作栏（fixed 贴在内容区底部） */
.footer-action-bar {
  position: fixed;
  left: 260px; /* 侧边栏展开宽度 */
  right: 0;
  bottom: 0;
  z-index: 20;
  padding: 12px 24px;
  background: rgba(255, 255, 255, 0.92);
  backdrop-filter: blur(8px);
  border-top: 1px solid #e2e8f0;
  box-shadow: 0 -4px 12px -6px rgba(15, 23, 42, 0.12);
}

/* 侧边栏收起时同步左偏移：选择器全部走全局 style 块（见文件末尾）。
   这里不能用 :global(.app-layout-premium.sidebar-collapsed) .footer-action-bar：
   scoped 编译会把 :global 整段提取后丢弃 .footer-action-bar，规则作用到根布局上无效（实测坑）。 */

.footer-action-inner {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
}

.dirty-tag {
  font-weight: 600;
}

/* 主内容卡片 */
.main-content-card {
  border-radius: 20px;
  border: none;
  box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05) !important;
}

/* 角色选择器 */
.role-selector {
  display: flex;
  align-items: center;
  gap: 16px;
  padding-bottom: 16px;
  border-bottom: 1px solid #f1f5f9;
  flex-wrap: wrap;
}

.role-selector-label {
  font-size: 14px;
  font-weight: 600;
  color: #475569;
}

.role-empty {
  color: #94a3b8;
  font-size: 13px;
}

.role-note {
  margin-top: 16px;
}

/* 权限树区块 */
.perm-tree-section {
  margin-top: 20px;
}

/* 权限详情面板 */
.perm-detail-section {
  margin-top: 16px;
  border: 1px solid #e2e8f0;
  border-radius: 12px;
  padding: 14px 16px;
  background: #ffffff;
  min-height: 60px;
}

.perm-detail-header {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.detail-icon {
  font-size: 15px;
  color: #3b82f6;
  background: #eff6ff;
  padding: 6px;
  border-radius: 8px;
}

.detail-title {
  font-size: 15px;
  font-weight: 700;
  color: #1e293b;
}

.detail-role-name {
  font-size: 14px;
  font-weight: 600;
  color: #334155;
}

.detail-role-code {
  font-family: 'JetBrains Mono', 'Fira Code', monospace;
  background: #f1f5f9;
  padding: 1px 8px;
  border-radius: 4px;
  color: #64748b;
  font-size: 11px;
}

.detail-count {
  margin-left: auto;
  font-size: 12px;
  font-weight: 600;
  color: #3b82f6;
  background: #eff6ff;
  padding: 2px 10px;
  border-radius: 999px;
}

.detail-desc {
  margin: 10px 0 0;
  font-size: 12.5px;
  color: #64748b;
}

.detail-admin-alert {
  margin-top: 10px;
}

.detail-groups {
  margin-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.detail-group {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}

.detail-group-label {
  flex-shrink: 0;
  width: 76px;
  font-size: 12px;
  font-weight: 600;
  color: #475569;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 6px;
  padding: 3px 8px;
  text-align: center;
}

.detail-group-items {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.detail-perm-tag {
  cursor: help;
}

.detail-empty {
  margin: 8px 0 0;
  font-size: 13px;
  color: #94a3b8;
}

.perm-tree-header {
  display: flex;
  align-items: baseline;
  gap: 12px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}

.tree-title {
  font-size: 15px;
  font-weight: 700;
  color: #1e293b;
}

.tree-hint {
  font-size: 12px;
  color: #94a3b8;
}

.perm-tree {
  --el-tree-node-content-height: 36px;
  border: 1px solid #f1f5f9;
  border-radius: 12px;
  padding: 10px 12px;
  background: #fafcff;
}

.perm-tree :deep(.el-tree-node__content) {
  border-radius: 8px;
}

.perm-tree :deep(.el-tree-node__content:hover) {
  background-color: #eff6ff;
}

/* admin 只读态：树置灰 */
.perm-tree.is-readonly {
  background: #f8fafc;
}

.perm-tree.is-readonly :deep(.el-tree-node__content:hover) {
  background-color: transparent;
}

/* 树节点：组节点加粗，叶子节点右侧显示权限码 */
.tree-node {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1;
}

.node-label {
  font-size: 14px;
  color: #334155;
}

.node-label.is-group {
  font-weight: 700;
  color: #1e293b;
}

.node-code {
  font-size: 11px;
  font-family: 'JetBrains Mono', 'Fira Code', monospace;
  color: #94a3b8;
  background: #f1f5f9;
  padding: 1px 6px;
  border-radius: 4px;
}
</style>

<!-- 全局样式：侧边栏收起时 footer 左偏移（跨组件选择 App.vue 根布局，scoped/:global 拼接不可靠，直接非 scoped） -->
<style>
.app-layout-premium.sidebar-collapsed .footer-action-bar {
  left: 64px;
}
</style>

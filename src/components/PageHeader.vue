<script setup lang="ts">
/**
 * 页面顶部标题栏（通用）
 * 用法：
 *   <PageHeader :icon="Box" :title="t('inventory.title')">
 *     <template #actions> ...右侧按钮... </template>
 *   </PageHeader>
 * 可选：subtitle 副标题（显示在标题下方）；未传 actions 插槽时右侧不渲染。
 */
withDefaults(
  defineProps<{
    /** 标题左侧图标组件（@element-plus/icons-vue 的图标组件） */
    icon: any
    /** 页面标题 */
    title: string
    /** 可选副标题 */
    subtitle?: string
  }>(),
  { subtitle: '' }
)
</script>

<template>
  <div class="page-header-premium">
    <div class="header-left">
      <el-icon class="header-icon"><component :is="icon" /></el-icon>
      <div class="header-text">
        <h1>{{ title }}</h1>
        <p v-if="subtitle">{{ subtitle }}</p>
      </div>
    </div>
    <div v-if="$slots.actions" class="header-right">
      <slot name="actions" />
    </div>
  </div>
</template>

<style lang="less" scoped>
@primary: #3b82f6;
@primary-bg: #eff6ff;
@title-color: #1e293b;
@sub-color: #64748b;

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
  color: @primary;
  background: @primary-bg;
  padding: 8px;
  border-radius: 12px;
  box-shadow: 0 4px 6px -1px rgba(59, 130, 246, 0.1);
}

.header-text {
  h1 {
    margin: 0;
    font-size: 24px;
    font-weight: 700;
    color: @title-color;
    letter-spacing: -0.5px;
  }

  p {
    margin: 4px 0 0;
    font-size: 14px;
    color: @sub-color;
  }
}

.header-right {
  display: flex;
  align-items: center;
  gap: 12px;
}
</style>

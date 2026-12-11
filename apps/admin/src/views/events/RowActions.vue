<script setup lang="ts">
/**
 * 场次行内动作（列表 / 联系表 / 移动端共用一份）。
 *
 * 原来一行并排 5 个按钮：名额名单、报名名单、编辑、导出海报、发布/取消，
 * 五者视觉重量相同，扫读时全是噪声。这里把主路径（名额 / 编辑）留在行内，
 * 其余收进「更多」菜单；三种版面共用，避免各写一遍导致行为漂移。
 */
import Icon from '../../components/ui/Icon.vue';

withDefaults(
  defineProps<{
    /** 原始状态：DRAFT 显示「发布」，CANCELLED 显示「恢复」，其余显示「取消」 */
    status: string;
    /** 名额弹窗是否正打开在这一行 */
    active?: boolean;
    /** 联系表 / 移动端空间小，把「名额 / 名单」压成「名单」 */
    compact?: boolean;
  }>(),
  { active: false, compact: false },
);

const emit = defineEmits<{ (e: 'action', id: string): void }>();
</script>

<template>
  <div class="flex items-center justify-end gap-1 whitespace-nowrap">
    <button
      type="button"
      class="row-act"
      :class="active ? 'is-on' : ''"
      @click="emit('action', 'seats')"
    >
      {{ compact ? '名单' : '名额' }}
    </button>
    <button type="button" class="row-act" @click="emit('action', 'edit')">编辑</button>
    <button
      v-if="status === 'DRAFT'"
      type="button"
      class="row-act is-brand"
      @click="emit('action', 'publish')"
    >
      发布
    </button>
    <el-dropdown trigger="click" @command="(cmd: string) => emit('action', cmd)">
      <button type="button" class="icon-btn" aria-label="更多操作" title="更多操作">
        <Icon name="more" :size="16" />
      </button>
      <template #dropdown>
        <el-dropdown-menu>
          <el-dropdown-item command="regs">报名名单</el-dropdown-item>
          <el-dropdown-item command="poster">导出海报</el-dropdown-item>
          <el-dropdown-item v-if="status === 'DRAFT'" command="publish">发布场次</el-dropdown-item>
          <el-dropdown-item v-if="status === 'CANCELLED'" command="restore">恢复场次</el-dropdown-item>
          <el-dropdown-item v-else-if="status !== 'DRAFT'" command="cancel" divided>
            取消场次
          </el-dropdown-item>
        </el-dropdown-menu>
      </template>
    </el-dropdown>
  </div>
</template>

<script setup lang="ts">
import { NAlert, NButton, NModal, NSpace } from 'naive-ui'
import type { DesktopSettings, TabInfo } from '../../electron/shared/types'
import { formatCourseLabel, formatTeacherPreference } from '../utils/format'

defineProps<{
  show: boolean
  settings: DesktopSettings
  tabs: TabInfo[]
  autoDropOnConflict: boolean
  checkSeat: boolean
}>()

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void
  (e: 'confirm'): void
}>()

function tabScopeLabel(settings: DesktopSettings, tabs: TabInfo[]): string {
  if (settings.tabScopeMode === 'auto') {
    return '自动发现全部（新开放分项自动纳入）'
  }
  const names = settings.selectedKklxdm.map((code) => {
    const found = tabs.find((t) => t.kklxdm === code)
    return found ? `${found.name}(${code})` : `类别 ${code}`
  })
  return `指定分项：${names.join('、')}`
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    title="确认开始正式选课"
    style="width: 520px; max-width: 92vw"
    :mask-closable="true"
    :close-on-esc="true"
    @update:show="emit('update:show', $event)"
  >
    <div class="confirm-body">
      <NAlert type="warning" :bordered="false">
        正式选课模式将向教务系统发送真实选课请求。启动后本轮配置将锁定，点击「停止」后可重新调整。
      </NAlert>

      <dl class="summary-list">
        <div class="summary-row">
          <dt>分项范围</dt>
          <dd>{{ tabScopeLabel(settings, tabs) }}</dd>
        </div>
        <div class="summary-row">
          <dt>余量检查</dt>
          <dd>{{ checkSeat ? `开启（最低余量 ${settings.minSeat}；余量未知将告警后继续尝试）` : '关闭' }}</dd>
        </div>
        <div class="summary-row">
          <dt>冲突自动退课</dt>
          <dd :class="{ 'danger-text': autoDropOnConflict }">
            {{ autoDropOnConflict ? '已开启（高风险：仅退唯一可退选修课）' : '已关闭（遇到冲突只告警，不退课）' }}
          </dd>
        </div>
        <div class="summary-row">
          <dt>目标课程（{{ settings.targets.length }} 条）</dt>
          <dd>
            <ul class="target-preview">
              <li v-for="item in settings.targets" :key="item.id">
                <strong>{{ formatCourseLabel(item).primary }}</strong>
                <span v-if="item.group"> · {{ item.group }}组限 {{ item.limit }} 门 · 优先级 {{ item.priority }}</span>
                <span v-if="item.kch && item.kw">（{{ item.kch }}）</span>
                · 教师：{{ formatTeacherPreference(item.teacher) }}
                <span v-if="item.sksj"> · 时间：{{ item.sksj }}</span>
              </li>
            </ul>
          </dd>
        </div>
      </dl>

      <div class="modal-footer">
        <NSpace justify="end">
          <NButton attr-type="button" @click="emit('update:show', false)">取消</NButton>
          <NButton
            type="primary"
            attr-type="button"
            data-testid="confirm-live-start"
            @click="emit('confirm')"
          >
            确认开始正式选课
          </NButton>
        </NSpace>
      </div>
    </div>
  </NModal>
</template>

<style scoped>
.confirm-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.summary-list {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
}

.summary-row {
  display: grid;
  grid-template-columns: 112px 1fr;
  gap: 8px;
  font-size: 13px;
}

.summary-row dt {
  color: #6b7280;
  font-weight: 600;
}

.summary-row dd {
  margin: 0;
  color: #111827;
}

.danger-text {
  color: #b91c1c;
  font-weight: 600;
}

.target-preview {
  margin: 0;
  padding-left: 16px;
  max-height: 140px;
  overflow: auto;
}

.target-preview li {
  margin-bottom: 4px;
}

.modal-footer {
  padding-top: 8px;
  border-top: 1px solid #e5e7eb;
}
</style>

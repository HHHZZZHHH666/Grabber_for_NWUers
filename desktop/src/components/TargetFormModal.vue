<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { NAlert, NButton, NModal, NSpace } from 'naive-ui'
import type { TargetRuleInput } from '../../electron/shared/types'
import { findDuplicateTarget } from '../utils/format'

const props = defineProps<{
  show: boolean
  editingRule: TargetRuleInput | null
  existingTargets: TargetRuleInput[]
}>()

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void
  (e: 'save', rule: TargetRuleInput): void
}>()

const showAdvanced = ref(false)
const groups = computed(() => [...new Set(props.existingTargets.map(item => item.group).filter(Boolean))])
const errorText = ref('')
const firstInputRef = ref<HTMLInputElement | null>(null)

const form = reactive<TargetRuleInput>({
  id: '',
  kch: '',
  kw: '',
  teacher: '',
  cls: '',
  jxbmc: '',
  sksj: '',
  jxdd: '',
  jxb: '',
  njdm_id: '',
})

function updateGroup(name: string) {
  const existing = props.existingTargets.filter(item => item.group === name.trim())
  form.limit = existing[0]?.limit ?? 1
  form.priority = Math.min(999, 1 + Math.max(0, ...existing.map(item => item.priority ?? 1)))
}

function resetFromProps() {
  form.limit = 1
  form.priority = 1
  errorText.value = ''
  if (props.editingRule) {
    Object.assign(form, props.editingRule)
    showAdvanced.value = Boolean(
      props.editingRule.cls ||
        props.editingRule.sksj ||
        props.editingRule.jxdd ||
        props.editingRule.jxbmc ||
        props.editingRule.jxb ||
        props.editingRule.njdm_id
    )
  } else {
    Object.assign(form, {
      id: `rule_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`,
      kch: '',
      kw: '',
      teacher: '',
      cls: '',
      jxbmc: '',
      sksj: '',
      jxdd: '',
      jxb: '',
      njdm_id: '',
    })
    showAdvanced.value = false
  }
}

watch(
  () => props.show,
  (open) => {
    if (open) {
      resetFromProps()
      nextTick(() => {
        firstInputRef.value?.focus()
      })
    }
  },
  { immediate: true }
)

const duplicateTarget = computed(() =>
  findDuplicateTarget(form, props.existingTargets, props.editingRule?.id)
)

const title = computed(() => (props.editingRule ? '编辑目标课程' : '添加目标课程（提前填写）'))

function close() {
  emit('update:show', false)
}

function clearError() {
  if (errorText.value) errorText.value = ''
}

function handleSubmit() {
  const kch = form.kch.trim()
  const kw = form.kw.trim()
  const jxb = form.jxb.trim().toUpperCase()
  const jxbmc = form.jxbmc.trim()

  if (!kch && !kw && !jxb && !jxbmc) {
    errorText.value = '请至少填写「课程名称关键词」或「课程号」其中一项。'
    firstInputRef.value?.focus()
    return
  }

  const group = form.group?.trim()
  if (group && ![form.limit, form.priority].every(value => Number.isInteger(value) && value! > 0 && value! <= 999)) {
    errorText.value = '上限和优先级请填写 1 至 999 的整数。'
    return
  }
  emit('save', {
    ...(group ? { group, limit: form.limit, priority: form.priority } : {}),
    id: form.id || `rule_${Date.now()}`,
    kch,
    kw,
    teacher: form.teacher.trim(),
    cls: form.cls.trim(),
    jxbmc,
    sksj: form.sksj.trim(),
    jxdd: form.jxdd.trim(),
    jxb,
    njdm_id: form.njdm_id.trim(),
  })
  close()
}

function onFormKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.preventDefault()
    close()
    return
  }
  if (e.key === 'Enter' && !e.isComposing && (e.target as HTMLElement)?.tagName === 'INPUT') {
    e.preventDefault()
    handleSubmit()
  }
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :title="title"
    style="width: 560px; max-width: 94vw; max-height: 92vh"
    content-style="display: flex; flex-direction: column; overflow: hidden;"
    :mask-closable="true"
    :close-on-esc="true"
    @update:show="emit('update:show', $event)"
  >
    <form class="target-form" novalidate @submit.prevent="handleSubmit" @keydown="onFormKeydown">
      <div class="form-scroll-body">
        <p class="form-intro">
        同一条规则内已填写的条件同时生效（AND）。若该课程已在课表中选中，即使教师不同也会视为已完成且不再换班。
      </p>

      <NAlert v-if="errorText" type="error" :bordered="false" role="alert" class="mb-12">
        {{ errorText }}
      </NAlert>

      <NAlert v-if="duplicateTarget" type="warning" :bordered="false" class="mb-12">
        检测到已存在相同课程（{{ duplicateTarget.kw || duplicateTarget.kch }}），保存前请确认是否需要重复规则。
      </NAlert>

      <div class="field-row">
        <div class="field-group">
          <label for="target-kw" class="field-label">课程名称关键词</label>
          <input
            id="target-kw"
            ref="firstInputRef"
            v-model="form.kw"
            type="text"
            class="native-input"
            placeholder="例如：大学物理、风光摄影"
            autocomplete="off"
            @input="clearError"
          />
          <span class="field-hint">与课程号至少填一项；仅填关键词命中多门课时会自动暂停</span>
        </div>

        <div class="field-group">
          <label for="target-kch" class="field-label">课程号</label>
          <input
            id="target-kch"
            v-model="form.kch"
            type="text"
            class="native-input"
            placeholder="例如：12003190"
            autocomplete="off"
            spellcheck="false"
            @input="clearError"
          />
          <span class="field-hint">推荐填写精确课程号以避免重名误匹配</span>
        </div>
      </div>

      <div class="field-group">
        <label for="target-teacher" class="field-label">教师偏好（按优先顺序，逗号分隔）</label>
        <input
          id="target-teacher"
          v-model="form.teacher"
          type="text"
          class="native-input"
          placeholder="留空表示不限；多教师示例：教师甲, 教师乙"
          autocomplete="off"
        />
        <span class="field-hint">
          排在前面的教师优先选择；不限教师不等于随机选班，若存在同优先级多候选班会自动暂停并提示。
        </span>
      </div>

      <div class="field-group">
        <label for="target-sksj" class="field-label">上课时间（选填）</label>
        <input
          id="target-sksj"
          v-model="form.sksj"
          type="text"
          class="native-input"
          placeholder="例如：星期三 或 星期二第3-4节"
          autocomplete="off"
        />
      </div>

      <div class="field-group">
        <label for="target-group" class="field-label">选课组（可选）</label>
        <input id="target-group" v-model="form.group" list="course-groups" class="native-input" maxlength="32" placeholder="留空独立选课，或输入组名，例如体育" @input="updateGroup(($event.target as HTMLInputElement).value)" />
        <datalist id="course-groups"><option v-for="name in groups" :key="name" :value="name" /></datalist>
        <div v-if="form.group?.trim()" class="field-row">
          <label>整组最多选（门）<input id="group-limit" v-model.number="form.limit" type="number" min="1" max="999" class="native-input" /></label>
          <label>优先级（1 最先）<input id="group-priority" v-model.number="form.priority" type="number" min="1" max="999" class="native-input" /></label>
        </div>
        <span v-if="form.group?.trim()" class="field-hint">同名即同组，修改上限对整组生效。优先级相同按列表顺序，已选课程计入上限。</span>
      </div>

      <div class="advanced-toggle">
        <button
          type="button"
          class="link-btn"
          :aria-expanded="showAdvanced"
          aria-controls="target-advanced-fields"
          @click="showAdvanced = !showAdvanced"
        >
          {{ showAdvanced ? '▾ 收起高级条件' : '▸ 展开高级条件（班号、地点、教学班标识等）' }}
        </button>
      </div>

      <div v-show="showAdvanced" id="target-advanced-fields" class="advanced-box">
        <div class="field-row">
          <div class="field-group">
            <label for="target-cls" class="field-label">班号</label>
            <input
              id="target-cls"
              v-model="form.cls"
              type="text"
              class="native-input"
              placeholder="例如：01 或 02"
              autocomplete="off"
              spellcheck="false"
            />
          </div>
          <div class="field-group">
            <label for="target-jxdd" class="field-label">上课地点 / 校区</label>
            <input
              id="target-jxdd"
              v-model="form.jxdd"
              type="text"
              class="native-input"
              placeholder="例如：长安校区"
              autocomplete="off"
            />
          </div>
        </div>

        <div class="field-row">
          <div class="field-group">
            <label for="target-jxbmc" class="field-label">教学班名称</label>
            <input
              id="target-jxbmc"
              v-model="form.jxbmc"
              type="text"
              class="native-input"
              placeholder="例如：(2026-2027-2)-12003190-02"
              autocomplete="off"
              spellcheck="false"
              @input="clearError"
            />
          </div>
          <div class="field-group">
            <label for="target-njdm" class="field-label">年级代码</label>
            <input
              id="target-njdm"
              v-model="form.njdm_id"
              type="text"
              class="native-input"
              placeholder="例如：2025（留空不过滤）"
              autocomplete="off"
              spellcheck="false"
            />
          </div>
        </div>

        <div class="field-group">
          <label for="target-jxb" class="field-label">教学班标识（32位十六进制 jxb_id）</label>
          <input
            id="target-jxb"
            v-model="form.jxb"
            type="text"
            class="native-input"
            placeholder="留空则按上述条件筛选"
            autocomplete="off"
            spellcheck="false"
            @input="clearError"
          />
        </div>
      </div>
      </div>

      <div class="modal-footer">
        <NSpace justify="end">
          <NButton attr-type="button" @click="close">取消</NButton>
          <NButton type="primary" attr-type="submit">保存目标</NButton>
        </NSpace>
      </div>
    </form>
  </NModal>
</template>

<style scoped>
.target-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 76vh;
}

.form-scroll-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow-y: auto;
  padding-right: 4px;
}

.form-intro {
  margin: 0;
  font-size: 13px;
  color: #4b5563;
  line-height: 1.5;
}

.mb-12 {
  margin-bottom: 4px;
}

.field-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

.field-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.field-label {
  font-size: 13px;
  font-weight: 600;
  color: #1f2937;
}

.field-hint {
  font-size: 12px;
  color: #6b7280;
  line-height: 1.4;
}

.native-input {
  width: 100%;
  min-height: 36px;
  padding: 6px 10px;
  font: inherit;
  font-size: 14px;
  color: #111827;
  background: #ffffff;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
}

.native-input:focus-visible {
  outline: 2px solid #2563eb;
  outline-offset: 1px;
  border-color: #2563eb;
}

.advanced-toggle {
  padding-top: 2px;
}

.link-btn {
  background: transparent;
  border: none;
  padding: 4px 0;
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  color: #2563eb;
  cursor: pointer;
}

.link-btn:focus-visible {
  outline: 2px solid #2563eb;
  outline-offset: 2px;
  border-radius: 4px;
}

.advanced-box {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
}

.modal-footer {
  margin-top: 6px;
  padding-top: 10px;
  border-top: 1px solid #e5e7eb;
}
</style>

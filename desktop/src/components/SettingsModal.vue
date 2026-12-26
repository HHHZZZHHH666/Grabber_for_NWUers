<script setup lang="ts">
import { nextTick, reactive, ref, watch } from 'vue'
import { NAlert, NButton, NModal, NSpace, NSwitch, NTabs, NTabPane } from 'naive-ui'
import type { AppMetaInfo, DesktopSettings } from '../../electron/shared/types'
import { clonePlain, isValidHttpsUrl } from '../utils/format'

const props = defineProps<{
  show: boolean
  settings: DesktopSettings
  autoDropOnConflict: boolean
  busy: boolean
  appMeta: AppMetaInfo | null
}>()

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void
  (e: 'save', payload: { settings: DesktopSettings; autoDropOnConflict: boolean }): void
}>()

const activeTab = ref('basic')
const errorText = ref('')
const baseInputRef = ref<HTMLInputElement | null>(null)
const accountInputRef = ref<HTMLInputElement | null>(null)
const localAutoDrop = ref(false)

const form = reactive<DesktopSettings>({
  base: '',
  indexPath: '/xsxk/zzxkyzb_cxZzxkYzbIndex.html',
  gnmkdm: 'N253512',
  accountScope: '',
  accountProfiles: [],
  tabScopeMode: 'auto',
  selectedKklxdm: [],
  targets: [],
  intervalSec: 2.5,
  checkSeat: true,
  minSeat: 1,
  beep: true,
  browserChannel: 'chrome',
  loginTimeoutMin: 5,
  waitOpenMin: 30,
  waitOpenRefreshSec: 5,
})

watch(
  () => props.show,
  (open) => {
    if (open) {
      activeTab.value = 'basic'
      errorText.value = ''
      Object.assign(form, clonePlain(props.settings))
      localAutoDrop.value = props.autoDropOnConflict
      nextTick(() => baseInputRef.value?.focus())
    }
  },
  { immediate: true }
)

function close() {
  emit('update:show', false)
}

function handleSave() {
  const trimmedBase = form.base.trim().replace(/\/+$/, '')
  if (!trimmedBase) {
    errorText.value = '请填写 NWU 教务系统 HTTPS 地址。'
    activeTab.value = 'basic'
    baseInputRef.value?.focus()
    return
  }
  const allowLocal = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(trimmedBase)
  if (!isValidHttpsUrl(trimmedBase) && !allowLocal) {
    errorText.value = '教务地址必须为有效的 https:// 地址（例如 https://jwgl.example.edu.cn/jwglxt）。'
    activeTab.value = 'basic'
    baseInputRef.value?.focus()
    return
  }

  const trimmedAccount = form.accountScope.trim()
  if (!trimmedAccount) {
    errorText.value = '请填写或选择一个本地账号档案代号（例如 stu_a，仅用于本地目录隔离，不保存密码）。'
    activeTab.value = 'basic'
    nextTick(() => accountInputRef.value?.focus())
    return
  }
  if (trimmedAccount.toLowerCase() === 'default' || /[\\/\0\r\n]/.test(trimmedAccount) || trimmedAccount.includes('..')) {
    errorText.value = '账号档案名不能为保留名 default，且不能包含路径分隔符。'
    activeTab.value = 'basic'
    nextTick(() => accountInputRef.value?.focus())
    return
  }

  emit('save', {
    settings: {
      ...clonePlain(form),
      base: trimmedBase,
      accountScope: trimmedAccount,
      intervalSec: Math.max(1, Number(form.intervalSec) || 2.5),
      minSeat: Math.max(1, Math.round(Number(form.minSeat) || 1)),
      loginTimeoutMin: Math.max(1, Math.round(Number(form.loginTimeoutMin) || 5)),
      waitOpenMin: Math.max(1, Math.round(Number(form.waitOpenMin) || 30)),
      waitOpenRefreshSec: Math.max(3, Math.round(Number(form.waitOpenRefreshSec) || 5)),
    },
    autoDropOnConflict: localAutoDrop.value,
  })
  close()
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    title="设置与关于"
    class="settings-modal-card"
    style="width: 600px; max-width: 94vw; max-height: 86vh; display: flex; flex-direction: column"
    :content-style="{ flex: '1 1 auto', overflowY: 'auto', minHeight: 0, paddingBottom: '10px' }"
    :footer-style="{ flex: '0 0 auto', paddingTop: '12px', paddingBottom: '14px', borderTop: '1px solid #e5e7eb' }"
    :mask-closable="true"
    :close-on-esc="true"
    @update:show="emit('update:show', $event)"
  >
    <NAlert v-if="busy" type="warning" :bordered="false" class="mb-12">
      任务运行中已锁定配置，停止任务后方可保存修改。
    </NAlert>
    <NAlert v-if="errorText" type="error" :bordered="false" role="alert" class="mb-12">
      {{ errorText }}
    </NAlert>

    <NTabs v-model:value="activeTab" type="line" animated>
      <NTabPane name="basic" tab="基础设置">
        <form class="settings-form" novalidate @submit.prevent="handleSave">
          <div class="field-group">
            <label for="setting-base" class="field-label">NWU 教务系统地址（HTTPS）*</label>
            <input
              id="setting-base"
              ref="baseInputRef"
              v-model="form.base"
              type="url"
              class="native-input"
              placeholder="例如：https://jwgl.example.edu.cn/jwglxt"
              autocomplete="off"
              spellcheck="false"
              :disabled="busy"
              @input="errorText = ''"
            />
            <span class="field-hint">
              请填写教务系统根地址，通常以 /jwglxt 结尾。粘贴自主选课页链接时，保存后会自动去掉页面路径和参数。
            </span>
          </div>

          <div class="field-group">
            <label for="setting-account" class="field-label">当前本地账号档案（目录隔离标识）*</label>
            <input
              id="setting-account"
              ref="accountInputRef"
              v-model="form.accountScope"
              type="text"
              class="native-input"
              placeholder="例如：账号A 或 stu_a（不可为 default）"
              autocomplete="off"
              spellcheck="false"
              :disabled="busy"
              @input="errorText = ''"
            />
            <div v-if="form.accountProfiles.length > 0" class="profile-pills">
              <span class="field-hint">已有档案快速切换：</span>
              <button
                v-for="prof in form.accountProfiles"
                :key="prof"
                type="button"
                class="profile-pill"
                :class="{ 'profile-pill-active': form.accountScope === prof }"
                :disabled="busy"
                @click="form.accountScope = prof; errorText = ''"
              >
                {{ prof }}
              </button>
            </div>
            <span class="field-hint">
              档案隔离不同站点和账号的登录信息、目标课程和待核对记录。可在「档案管理」中为当前档案设置自动登录。
            </span>
          </div>

          <div class="field-row">
            <div class="field-group">
              <label for="setting-browser" class="field-label">登录浏览器偏好</label>
              <select id="setting-browser" v-model="form.browserChannel" class="native-input" :disabled="busy">
                <option value="chrome">优先本机 Chrome（缺失自动回退）</option>
                <option value="msedge">优先本机 Edge（缺失自动回退）</option>
                <option value="">自动检测可用浏览器</option>
              </select>
            </div>
            <div class="field-group">
              <label for="setting-interval" class="field-label">轮询间隔（秒）</label>
              <input
                id="setting-interval"
                v-model.number="form.intervalSec"
                type="number"
                min="1"
                max="60"
                step="0.5"
                class="native-input"
                :disabled="busy"
              />
            </div>
          </div>

          <div class="field-row">
            <div class="field-group">
              <label for="setting-minseat" class="field-label">最低余量阈值</label>
              <input
                id="setting-minseat"
                v-model.number="form.minSeat"
                type="number"
                min="1"
                max="50"
                step="1"
                class="native-input"
                :disabled="busy"
              />
            </div>
            <div class="field-group">
              <label for="setting-waitopen" class="field-label">未开放刷新间隔（秒）</label>
              <input
                id="setting-waitopen"
                v-model.number="form.waitOpenRefreshSec"
                type="number"
                min="3"
                max="60"
                step="1"
                class="native-input"
                :disabled="busy"
              />
            </div>
          </div>

          <div class="field-row">
            <div class="field-group">
              <label for="setting-gnmkdm" class="field-label">功能模块代码（gnmkdm）</label>
              <input
                id="setting-gnmkdm"
                v-model="form.gnmkdm"
                type="text"
                class="native-input"
                autocomplete="off"
                spellcheck="false"
                :disabled="busy"
              />
            </div>
            <div class="field-group">
              <label for="setting-logintimeout" class="field-label">登录超时（分钟）</label>
              <input
                id="setting-logintimeout"
                v-model.number="form.loginTimeoutMin"
                type="number"
                min="1"
                max="30"
                step="1"
                class="native-input"
                :disabled="busy"
              />
            </div>
          </div>
        </form>
      </NTabPane>

      <NTabPane name="advanced" tab="高级与风险控制">
        <div class="settings-form">
          <div class="risk-card">
            <div class="risk-header">
              <div>
                <div class="field-label">冲突自动退课（仅本次有效，不保存）</div>
                <div class="field-hint">
                  默认关闭。仅对“唯一且可退的通识选修课（kklxdm=10 且 rwlx=2）”生效；多源冲突或必修课一律只告警不退课。
                </div>
              </div>
              <NSwitch v-model:value="localAutoDrop" :disabled="busy" aria-label="冲突自动退课" />
            </div>

            <NAlert v-if="localAutoDrop" type="error" :bordered="false" role="alert" class="mt-8">
              高风险提示：自动退课尚未完成完整线上验证。若退掉原课后目标课未能确认选上（例如满员或会话失效），程序将暂停该目标并标记“待核对”，请及时人工核对课表。每次重新打开软件均会重置为关闭。
            </NAlert>
          </div>
        </div>
      </NTabPane>

      <NTabPane name="about" tab="关于与许可">
        <div class="about-box">
          <p class="about-title">
            <strong>{{ appMeta?.productName || 'Grabber_for_NWUers' }}</strong>
            <span v-if="appMeta">v{{ appMeta.version }}</span>
          </p>
          <p class="about-desc">
            面向 NWU 同学的本地正方教务选课桌面工具。{{ appMeta?.upstreamCredit || '致谢原项目 ThisIsLittleSky/grabber 与桌面模板 electron-vite-vue。' }}
          </p>

          <details class="license-details">
            <summary>原项目 MIT 许可（ThisIsLittleSky/grabber）</summary>
            <pre class="license-pre">{{ appMeta?.licenses.upstream || 'MIT License - Copyright (c) 2026 ThisIsLittleSky' }}</pre>
          </details>

          <details class="license-details">
            <summary>桌面工程模板 MIT 许可（electron-vite-vue）</summary>
            <pre class="license-pre">{{ appMeta?.licenses.template || 'MIT License - Copyright (c) 2023 草鞋没号' }}</pre>
          </details>
        </div>
      </NTabPane>
    </NTabs>

    <template #footer>
      <div class="modal-footer-bar">
        <NSpace justify="end">
          <NButton attr-type="button" @click="close">关闭</NButton>
          <NButton type="primary" :disabled="busy" @click="handleSave">保存设置</NButton>
        </NSpace>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.settings-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-top: 6px;
}

.mb-12 {
  margin-bottom: 10px;
}

.mt-8 {
  margin-top: 8px;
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
  line-height: 1.45;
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

.profile-pills {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 2px;
}

.profile-pill {
  padding: 2px 8px;
  font-size: 12px;
  border-radius: 999px;
  border: 1px solid #cbd5e1;
  background: #f8fafc;
  color: #334155;
  cursor: pointer;
}

.profile-pill-active {
  border-color: #2563eb;
  background: #eff6ff;
  color: #1d4ed8;
  font-weight: 600;
}

.risk-card {
  padding: 12px;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
}

.risk-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
}

.about-box {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 6px;
}

.about-title {
  margin: 0;
  display: flex;
  gap: 8px;
  align-items: baseline;
  font-size: 15px;
}

.about-desc {
  margin: 0;
  font-size: 13px;
  color: #4b5563;
  line-height: 1.5;
}

.license-details {
  border: 1px solid #e5e7eb;
  border-radius: 6px;
  padding: 8px 10px;
  background: #f9fafb;
}

.license-details summary {
  cursor: pointer;
  font-size: 13px;
  font-weight: 600;
  color: #1f2937;
}

.license-pre {
  margin: 8px 0 0;
  white-space: pre-wrap;
  font-size: 11px;
  line-height: 1.45;
  max-height: 160px;
  overflow: auto;
  color: #374151;
}

.modal-footer-bar {
  width: 100%;
}
</style>

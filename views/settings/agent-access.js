/*
## 核心功能
分渠道管理本机命令授权，微信草稿授权绑定用户选定的默认公众号。
## 输入
设置页和宿主容器。
## 输出
授权开关和人工核对按钮。
## 定位
「AI/第三方服务」设置中的桌面专属组件。
## 依赖
Obsidian 设置 API。
## 维护规则
默认关闭，不通过 CLI 自行提权。
*/
import { Setting, Notice, toReadableError } from '../apple-style-view-shared.js';

/** @param {AppleStyleSettingTabContract} tab @param {HTMLElement} containerEl */
const renderWechatDraftAccess = (tab, containerEl) => {
  const { wechatAccounts: accounts = [], defaultAccountId: defaultId } = tab.plugin.settings;
  const account = accounts.find(item => item.id && item.id === defaultId && item.appId?.trim());
  const appId = account?.appId;
  const { agentDraftAccountId, agentDraftAppId, agentDraftPending } = tab.plugin.settings;
  const enabled = !!agentDraftPending || (!!account && agentDraftAccountId === defaultId && agentDraftAppId === appId);
  const description = account
    ? `允许本机 CLI 指定库内笔记、上传素材并为默认公众号「${account.name}」新建微信草稿，不会公开发布。`
    : '请先在「微信」页配置并选择默认公众号。';
  new Setting(containerEl).setName('允许本机 CLI 新建微信草稿')
    .setDesc(description + (agentDraftPending ? '上次草稿结果待核对，请先检查公众号草稿箱，关闭再开启可解除阻止。' : ''))
    .addToggle(toggle => toggle.setValue(enabled).setDisabled(!account && !enabled).onChange(async value => {
      toggle.setDisabled(true);
      try {
        const current = tab.plugin.settings;
        if (value && (!account || current.defaultAccountId !== defaultId || current.agentDraftPending ||
          !current.wechatAccounts.some(item => item.id === defaultId && item.appId === appId))) return;
        const saved = await tab.plugin.saveSettings({ ...current,
          agentDraftAccountId: value ? defaultId : '', agentDraftAppId: value ? appId : '',
          agentDraftPending: value ? current.agentDraftPending : null });
        if (!saved?.success) toggle.setValue(enabled);
      } catch (error) {
        toggle.setValue(enabled);
        new Notice(`保存草稿授权失败：${toReadableError(error).message}`);
      } finally {
        tab.renderSettingsContent();
      }
    }));
};

/** @param {AppleStyleSettingTabContract} tab @param {HTMLElement} containerEl */
export const renderAgentAccess = (tab, containerEl) => {
  renderWechatDraftAccess(tab, containerEl);
  for (const [key, label, description] of [
    ['agentBrowserEnabled', '允许本机 CLI 使用浏览器插件', '查询平台和任务，投递文章或小红书卡片。X 长文仅存草稿，Thread 需手动发送。'],
    ['agentImagesEnabled', '允许本机 CLI 新建微信图片草稿', '允许生成卡片或使用笔记贴图，需同时授权默认公众号。'],
    ['agentFeishuEnabled', '允许本机 CLI 新建飞书文档', '使用当前飞书应用和文件夹，仅新建，不覆盖已有文档。'],
  ]) {
    const enabled = tab.plugin.settings[key] === true;
    new Setting(containerEl).setName(label).setDesc(description).addToggle(toggle =>
      toggle.setValue(enabled).onChange(async value => {
        toggle.setDisabled(true);
        try {
          const saved = await tab.plugin.saveSettings({ ...tab.plugin.settings, [key]: value });
          if (!saved?.success) toggle.setValue(enabled);
        } catch {
          toggle.setValue(enabled);
          new Notice('保存本机命令授权失败');
        } finally {
          toggle.setDisabled(false);
        }
      }));
  }
  const pending = tab.plugin.settings.agentPublishPending;
  if (pending) {
    new Setting(containerEl).setName('上次本机投递结果待核对')
      .setDesc('请检查浏览器插件任务、公众号草稿箱或飞书文件夹。解除阻止不会重新投递。')
      .addButton(button => button.setButtonText('我已核对，解除阻止').onClick(async () => {
        if (pending !== tab.plugin.settings.agentPublishPending) {
          tab.renderSettingsContent();
          return;
        }
        button.setDisabled(true);
        try {
          const saved = await tab.plugin.saveSettings({ ...tab.plugin.settings, agentPublishPending: null });
          if (saved?.success) tab.renderSettingsContent();
          else new Notice('解除阻止失败');
        } catch {
          new Notice('解除阻止失败');
        } finally {
          button.setDisabled(false);
        }
      }));
  }
};

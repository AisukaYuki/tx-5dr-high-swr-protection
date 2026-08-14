const PLUGIN_NAME = 'High SWR Protection';
const PANEL_ID = 'swr-status';
const PAGE_ID = 'swr-monitor';

let highSwrStartTime = null;
let lastNotifiedTime = 0;
let isStopped = false;
let currentSwr = null;
let lastReportedTx = false;
let lastSwrReportTime = 0;
let staleTimer = null;

function readNumber(value, fallback) {
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function readBoolean(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

function readString(value, fallback) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : fallback;
}

function getSWRThreshold(ctx) {
  return readNumber(ctx.config.swrThreshold, 2.0);
}

function buildWebhookPayload(webhookUrl, messageText, ctx, swrValue, threshold, isTest) {
  const baseInfo = {
    event: isTest ? 'high_swr_protection_test' : 'high_swr_protection',
    timestamp: new Date().toISOString(),
    plugin: PLUGIN_NAME,
    operator: ctx.operator.callsign,
    frequency: ctx.radio.frequency,
    band: ctx.radio.band,
    swr: swrValue,
    threshold: threshold,
    isTransmitting: ctx.operator.isTransmitting,
    message: messageText,
  };

  if (webhookUrl.includes('oapi.dingtalk.com')) {
    return {
      msgtype: 'markdown',
      markdown: {
        title: isTest ? 'SWR保护测试' : '高驻波保护触发',
        text: messageText,
      },
    };
  }

  if (webhookUrl.includes('qyapi.weixin.qq.com')) {
    return {
      msgtype: 'markdown',
      markdown: { content: messageText },
    };
  }

  if (webhookUrl.includes('open.feishu.cn') || webhookUrl.includes('open.larksuite.com')) {
    return {
      msg_type: 'text',
      content: { text: messageText },
    };
  }

  if (webhookUrl.includes('sctapi.ftqq.com') || webhookUrl.includes('sc.ftqq.com')) {
    return {
      title: isTest ? 'SWR保护测试' : '高驻波保护触发',
      desp: messageText,
    };
  }

  return baseInfo;
}

async function sendWebhook(ctx, swrValue, threshold, isTest) {
  let webhookUrl = readString(ctx.config.webhookUrl, '');
  if (!webhookUrl) {
    ctx.log.warn('Webhook URL not configured');
    return false;
  }
  if (!ctx.fetch) {
    ctx.log.warn('Network permission not granted, cannot send webhook');
    return false;
  }

  webhookUrl = webhookUrl.replace(/[`"'<>]/g, '').trim();

  if (!isTest) {
    const now = Date.now();
    const minInterval = readNumber(ctx.config.webhookMinInterval, 60) * 1000;
    if (now - lastNotifiedTime < minInterval) {
      return false;
    }
    lastNotifiedTime = now;
  }

  const swrDisplay = swrValue !== null && swrValue !== undefined ? swrValue.toFixed(2) : '-';
  const messageText = isTest
    ? `**SWR保护测试**\n\n- 操作员: ${ctx.operator.callsign || '-'}\n- 频率: ${ctx.radio.frequency || '-'}\n- 波段: ${ctx.radio.band || '-'}\n- SWR阈值: ${threshold.toFixed(1)}\n- 时间: ${new Date().toLocaleString('zh-CN')}`
    : `**高驻波保护触发**\n\n- 操作员: ${ctx.operator.callsign || '-'}\n- 频率: ${ctx.radio.frequency || '-'}\n- 波段: ${ctx.radio.band || '-'}\n- 当前SWR: ${swrDisplay}\n- SWR阈值: ${threshold.toFixed(1)}\n- 发射状态: ${ctx.operator.isTransmitting ? '发射中' : '未发射'}\n- 时间: ${new Date().toLocaleString('zh-CN')}`;

  const payload = buildWebhookPayload(webhookUrl, messageText, ctx, swrValue, threshold, isTest);

  try {
    const response = await ctx.fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const responseText = await response.text().catch(() => '');

    if (!response.ok) {
      ctx.log.warn('Webhook notification failed', {
        status: response.status,
        isTest,
        response: responseText.substring(0, 500),
      });
      return false;
    }

    if (responseText) {
      try {
        const respJson = JSON.parse(responseText);
        if (respJson.errcode !== undefined && respJson.errcode !== 0) {
          ctx.log.warn('Webhook API returned error', {
            errcode: respJson.errcode,
            errmsg: respJson.errmsg,
            isTest,
          });
          return false;
        }
        if (respJson.code !== undefined && respJson.code !== 0) {
          ctx.log.warn('Webhook API returned error', {
            code: respJson.code,
            msg: respJson.msg,
            isTest,
          });
          return false;
        }
      } catch (_e) {
        // ignore
      }
    }

    ctx.log.info('Webhook notification sent', {
      swr: swrValue,
      threshold,
      isTest,
      response: responseText.substring(0, 200),
    });
    return true;
  } catch (error) {
    ctx.log.warn('Webhook notification error', { error: error.message, isTest });
    return false;
  }
}

// 推送状态给 iframe panel
function pushStatusToIframe(ctx, swr, threshold) {
  if (!ctx.ui || !ctx.ui.pushToPage) return;
  const isHigh = highSwrStartTime !== null;
  const highDurationMs = highSwrStartTime ? Date.now() - highSwrStartTime : 0;
  try {
    ctx.ui.pushToPage(PAGE_ID, 'swrStatus', {
      swr: typeof swr === 'number' ? swr : null,
      threshold: threshold,
      status: isStopped ? 'stopped' : (isHigh ? 'warning' : 'normal'),
      highDuration: isHigh ? `${(highDurationMs / 1000).toFixed(1)}s` : '-',
      transmitting: ctx.operator.isTransmitting ? 'yes' : 'no',
    });
  } catch (e) {
    // 推送失败不阻塞主流程
  }
}

// 处理 iframe 传回的 SWR 数据
function handleReportedSwr(swr, isTx, ctx) {
  lastSwrReportTime = Date.now();
  lastReportedTx = !!isTx;
  currentSwr = swr;

  const threshold = getSWRThreshold(ctx);

  ctx.log.info('SWR reported from iframe', {
    swr: currentSwr,
    threshold,
    isTx: lastReportedTx,
    isStopped,
  });

  const durationThreshold = readNumber(ctx.config.durationThreshold, 2) * 1000;

  if (currentSwr >= threshold) {
    if (highSwrStartTime === null) {
      highSwrStartTime = Date.now();
      ctx.log.info('High SWR detected, starting duration timer', { swr: currentSwr, threshold });
    }

    const highDuration = Date.now() - highSwrStartTime;

    if (highDuration >= durationThreshold && lastReportedTx && !isStopped) {
      isStopped = true;
      const autoOnly = readBoolean(ctx.config.stopAutoOnly, false);
      ctx.log.warn('High SWR exceeded threshold, stopping transmission', {
        swr: currentSwr,
        threshold,
        durationMs: highDuration,
        autoOnly,
      });

      // 停止发射并关闭发射开关
      // 硬停止（autoOnly=false，默认）：立即中断当前 TX 射频 + 关闭发射开关
      // 软停止（autoOnly=true）：只关闭发射开关（automation），不中断手动发射
      try {
        if (!autoOnly) {
          // 硬中断当前射频发射（PTT/音频）
          ctx.operator.haltTransmission();
          ctx.log.info('Transmission hard-interrupted');
        }
        // 关闭发射开关（两种模式都执行），用户需手动重新打开才能发射
        ctx.operator.stopTransmitting();
        ctx.log.info('Transmit switch disabled', { autoOnly });
      } catch (err) {
        ctx.log.warn('Stop transmission failed', { error: err.message });
      }

      // 通过 eventBus 通知其他自动插件暂停（自愿协作机制）
      // 注意：TX-5DR 无插件级强制暂停 API，其他插件需自愿订阅此 topic 并停止
      if (ctx.eventBus) {
        try {
          ctx.eventBus.publish('tx5dr.stop-automation.request', {
            reason: 'high-swr-protection',
            swr: currentSwr,
            threshold,
            operatorId: ctx.operator.id,
            hard: !autoOnly,
            timestamp: Date.now(),
          });
          ctx.log.info('Stop-automation notification published to other plugins');
        } catch (err) {
          ctx.log.warn('eventBus publish failed', { error: err.message });
        }
      }

      if (readBoolean(ctx.config.enableWebhook, false)) {
        sendWebhook(ctx, currentSwr, threshold, false).catch(err => {
          ctx.log.warn('Webhook send error', { error: err.message });
        });
      }
    }
  } else {
    if (highSwrStartTime !== null) {
      ctx.log.info('SWR returned to normal', { swr: currentSwr, threshold });
    }
    highSwrStartTime = null;
    isStopped = false;
  }

  // 推送状态给 iframe（让 iframe 显示 stopped/warning 状态）
  pushStatusToIframe(ctx, currentSwr, threshold);

  // 设置过期检测：如果 3 秒没收到新数据，认为连接断开
  if (staleTimer) clearTimeout(staleTimer);
  staleTimer = setTimeout(() => {
    currentSwr = null;
    ctx.log.warn('SWR data stale (no iframe report for 3s)');
    pushStatusToIframe(ctx, null, getSWRThreshold(ctx));
  }, 3000);
}

export default {
  name: PLUGIN_NAME,
  version: '1.6.1',
  type: 'utility',
  description: 'pluginDescription',
  instanceScope: 'operator',
  permissions: ['radio:read', 'network', 'operator:transmit-control', 'plugin:event-bus'],

  // operator:transmit-control 权限要求：必须实现此方法，返回 true 才能调用 haltTransmission
  isAutoCallEnabled(ctx) {
    return true;
  },

  settings: {
    pluginInfo: {
      type: 'info',
      default: '',
      label: 'pluginInfo',
      description: 'pluginInfoDesc',
      scope: 'operator',
    },
    swrThreshold: {
      type: 'number',
      default: 2.0,
      label: 'swrThreshold',
      description: 'swrThresholdDesc',
      scope: 'operator',
      min: 1.0,
      max: 10.0,
      step: 0.1,
    },
    durationThreshold: {
      type: 'number',
      default: 2,
      label: 'durationThreshold',
      description: 'durationThresholdDesc',
      scope: 'operator',
      min: 1,
      max: 30,
    },
    stopAutoOnly: {
      type: 'boolean',
      default: false,
      label: 'stopAutoOnly',
      description: 'stopAutoOnlyDesc',
      scope: 'operator',
    },
    webhookSection: {
      type: 'info',
      default: '',
      label: 'webhookSection',
      description: 'webhookSectionDesc',
      scope: 'operator',
    },
    enableWebhook: {
      type: 'boolean',
      default: false,
      label: 'enableWebhook',
      description: 'enableWebhookDesc',
      scope: 'operator',
    },
    webhookUrl: {
      type: 'string',
      default: '',
      label: 'webhookUrl',
      description: 'webhookUrlDesc',
      scope: 'operator',
    },
    webhookMinInterval: {
      type: 'number',
      default: 60,
      label: 'webhookMinInterval',
      description: 'webhookMinIntervalDesc',
      scope: 'operator',
      min: 5,
      max: 3600,
    },
  },

  ui: {
    dir: 'ui',
    pages: [
      {
        id: PAGE_ID,
        title: 'swrMonitorPage',
        entry: 'swr-monitor.html',
        accessScope: 'operator',
        resourceBinding: 'operator',
      },
    ],
  },

  panels: [
    {
      id: PANEL_ID,
      title: 'panelTitle',
      component: 'iframe',
      pageId: PAGE_ID,
      width: 'half',
    },
  ],

  quickActions: [
    {
      id: 'reset-state',
      label: 'resetState',
    },
    {
      id: 'test-webhook',
      label: 'testWebhook',
    },
  ],

  quickSettings: [
    { settingKey: 'swrThreshold' },
    { settingKey: 'enableWebhook' },
  ],

  onLoad(ctx) {
    highSwrStartTime = null;
    isStopped = false;
    lastNotifiedTime = 0;
    currentSwr = null;
    lastReportedTx = false;
    lastSwrReportTime = 0;

    ctx.log.info('High SWR protection plugin loaded, using iframe WebSocket bridge');

    // 注册 iframe page handler，接收 iframe 传回的数据
    if (ctx.ui && ctx.ui.registerPageHandler) {
      ctx.ui.registerPageHandler({
        async onMessage(pageId, action, data, requestContext) {
          if (pageId !== PAGE_ID) return null;

          if (action === 'reportSwr') {
            const swr = data && typeof data.swr === 'number' ? data.swr : null;
            const isTx = data ? !!data.isTx : false;
            if (swr !== null) {
              handleReportedSwr(swr, isTx, ctx);
            }
            return { ok: true };
          }

          if (action === 'getConfig') {
            return {
              threshold: getSWRThreshold(ctx),
              durationThreshold: readNumber(ctx.config.durationThreshold, 2),
              enableWebhook: readBoolean(ctx.config.enableWebhook, false),
            };
          }

          return null;
        },
      });
    } else {
      ctx.log.warn('registerPageHandler not available, iframe communication disabled');
    }
  },

  onUnload(ctx) {
    if (staleTimer) {
      clearTimeout(staleTimer);
      staleTimer = null;
    }
    highSwrStartTime = null;
    isStopped = false;
    ctx.log.info('High SWR protection plugin unloaded');
  },

  hooks: {
    onConfigChange(changes, ctx) {
      if (changes.swrThreshold !== undefined) {
        const threshold = getSWRThreshold(ctx);
        ctx.log.info('SWR threshold updated', { threshold });
        // 推送新阈值给 iframe
        pushStatusToIframe(ctx, currentSwr, threshold);
      }
    },

    onUserAction(actionId, _payload, ctx) {
      if (actionId === 'reset-state') {
        highSwrStartTime = null;
        isStopped = false;
        lastNotifiedTime = 0;
        currentSwr = null;
        ctx.log.info('High SWR protection state reset');
        pushStatusToIframe(ctx, null, getSWRThreshold(ctx));
      }

      if (actionId === 'test-webhook') {
        const webhookUrl = readString(ctx.config.webhookUrl, '');
        if (!webhookUrl) {
          ctx.log.warn('Cannot test webhook: URL not configured');
          return;
        }
        const threshold = getSWRThreshold(ctx);
        ctx.log.info('Testing webhook notification', { url: webhookUrl });
        sendWebhook(ctx, currentSwr, threshold, true)
          .then(ok => {
            if (ok) {
              ctx.log.info('Webhook test succeeded');
            } else {
              ctx.log.warn('Webhook test failed');
            }
          })
          .catch(err => {
            ctx.log.warn('Webhook test error', { error: err.message });
          });
      }
    },
  },
};

// SWR Monitor iframe - 订阅前端 WebSocket meter 数据并通过 bridge 传回后端
(function () {
  'use strict';

  var bridge = window.tx5dr;
  var ws = null;
  var wsRetryTimer = null;
  var wsRetryDelay = 1000;
  var lastSwrSent = null;
  var lastSwrSentTime = 0;
  var threshold = 2.0;

  var el = {
    swrValue: document.getElementById('swr-value'),
    swrBar: document.getElementById('swr-bar'),
    thresholdText: document.getElementById('threshold-text'),
    txPill: document.getElementById('tx-pill'),
    error: document.getElementById('error'),
  };

  function setError(msg) {
    if (msg) {
      el.error.textContent = msg;
      el.error.classList.add('show');
    } else {
      el.error.classList.remove('show');
    }
  }

  function setSwrDisplay(swr, status, isTx) {
    el.swrValue.textContent = swr !== null && swr !== undefined ? swr.toFixed(2) : '-';
    el.swrValue.className = 'swr-value ' + (status || 'unknown');

    var pct = 0;
    if (swr !== null && swr > 1) {
      pct = Math.min(100, ((swr - 1) / 4) * 100);
    }
    el.swrBar.style.width = pct + '%';
    el.swrBar.className = 'bar-fill ' + (status || '');

    el.thresholdText.textContent = '≤' + threshold.toFixed(1);

    if (status === 'stopped') {
      el.txPill.textContent = '已停止';
      el.txPill.className = 'pill stopped';
    } else if (status === 'warning') {
      el.txPill.textContent = isTx ? 'TX!' : '偏高';
      el.txPill.className = 'pill warning';
    } else if (isTx) {
      el.txPill.textContent = 'TX';
      el.txPill.className = 'pill tx';
    } else {
      el.txPill.textContent = 'RX';
      el.txPill.className = 'pill rx';
    }
  }

  // 初始状态
  setSwrDisplay(null, 'unknown', false);

  // 通过 bridge 把 SWR 传回后端（节流：值变化立即发，不变则 500ms 一次）
  function reportSwrToBackend(swr, isTx) {
    if (!bridge || !bridge.invoke) return;
    var now = Date.now();
    if (swr === lastSwrSent && now - lastSwrSentTime < 500) return;
    lastSwrSent = swr;
    lastSwrSentTime = now;
    bridge.invoke('reportSwr', { swr: swr, isTx: !!isTx, ts: now }).catch(function (e) {
      setError('bridge.invoke 失败: ' + (e && e.message || e));
    });
  }

  // WebSocket 路径（已确认 /api/ws 优先）
  var WS_CANDIDATES = [
    (location.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + location.host + '/api/ws',
    (location.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + location.host + '/ws',
  ];
  var wsCandidateIdx = 0;

  function tryConnect() {
    if (wsRetryTimer) { clearTimeout(wsRetryTimer); wsRetryTimer = null; }
    if (wsCandidateIdx >= WS_CANDIDATES.length) {
      wsCandidateIdx = 0;
    }
    var url = WS_CANDIDATES[wsCandidateIdx];
    wsCandidateIdx++;

    try {
      ws = new WebSocket(url);
    } catch (e) {
      setError('WebSocket 创建失败: ' + e.message);
      scheduleRetry();
      return;
    }

    ws.onopen = function () {
      setError('');
      console.log('[swr-monitor] WebSocket connected:', url);
      // 成功路径放第一位
      var idx = WS_CANDIDATES.indexOf(url);
      if (idx > 0) {
        WS_CANDIDATES.splice(idx, 1);
        WS_CANDIDATES.unshift(url);
      }
      wsCandidateIdx = 0;
    };

    ws.onmessage = function (event) {
      var msg;
      try { msg = JSON.parse(event.data); } catch (e) { return; }
      if (!msg) return;

      // 匹配 meterData 消息
      var data = msg.data || msg.payload || msg;
      if (msg.type !== 'meterData' && !data.swr) return;

      var swrObj = data.swr;
      var swr = null;
      if (swrObj && typeof swrObj.swr === 'number') {
        swr = swrObj.swr;
      } else if (typeof swrObj === 'number') {
        swr = swrObj;
      }
      if (swr === null) return;

      // 判断发射状态
      var isTx = false;
      if (data.power && data.power.watts > 0) isTx = true;
      else if (data.alc && data.alc.raw > 0) isTx = true;

      // 本地显示
      var status = 'normal';
      if (swr >= threshold) status = 'warning';
      setSwrDisplay(swr, status, isTx);

      // 传回后端
      reportSwrToBackend(swr, isTx);
    };

    ws.onerror = function () {
      setError('WebSocket 错误 (' + url + ')');
    };

    ws.onclose = function () {
      console.log('[swr-monitor] WebSocket closed:', url);
      ws = null;
      scheduleRetry();
    };
  }

  function scheduleRetry() {
    if (wsRetryTimer) return;
    wsRetryTimer = setTimeout(function () {
      wsRetryTimer = null;
      tryConnect();
    }, wsRetryDelay);
  }

  // 接收后端推送的状态更新（保护触发、阈值变更等）
  if (bridge && bridge.onPush) {
    bridge.onPush('swrStatus', function (data) {
      if (!data) return;
      if (typeof data.threshold === 'number') threshold = data.threshold;
      var swr = typeof data.swr === 'number' ? data.swr : null;
      setSwrDisplay(swr, data.status, data.transmitting === 'yes');
    });
  }

  // 请求初始配置
  if (bridge && bridge.invoke) {
    bridge.invoke('getConfig').then(function (cfg) {
      if (cfg && typeof cfg.threshold === 'number') {
        threshold = cfg.threshold;
        el.thresholdText.textContent = '≤' + threshold.toFixed(1);
      }
    }).catch(function () {});
  }

  // 高度自适应
  function autoResize() {
    if (bridge && bridge.resize) {
      var h = document.body.scrollHeight;
      if (h > 0) bridge.resize(h);
    }
  }
  if (window.ResizeObserver) {
    new ResizeObserver(autoResize).observe(document.body);
  }
  setTimeout(autoResize, 100);

  // 启动
  tryConnect();
})();

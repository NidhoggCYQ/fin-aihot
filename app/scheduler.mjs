import { runFullPipeline } from './pipeline/runner.mjs';
import { generateBriefing } from './content/briefing.mjs';

/**
 * Lightweight background scheduler for 24h cloud deployments.
 * Runs incremental live collection and auto-publishes the daily briefing at 07:30 Beijing Time.
 */
export function createScheduler({ store, snapshotsDir, providers, onEvent = () => {} }) {
  let timer = null;
  let running = false;
  let lastRunAt = null;
  let lastBriefDate = null;

  async function tick() {
    if (running) return;
    running = true;
    try {
      const cfg = store.getSetting('scheduler', { enabled: false, intervalMinutes: 30 });
      if (!cfg.enabled) return;

      lastRunAt = new Date().toISOString();
      await runFullPipeline({
        store,
        snapshotsDir,
        providers,
        mode: 'live',
        useLlm: providers.isConfigured(),
        onProgress: onEvent
      });

      // Check Beijing Time 07:25–08:30 window for daily morning briefing
      const bj = new Date(Date.now() + 8 * 3600 * 1000);
      const bjDate = bj.toISOString().slice(0, 10);
      const hh = bj.getUTCHours();
      if (hh >= 7 && hh <= 8 && lastBriefDate !== bjDate) {
        const existing = store.db.prepare('SELECT id FROM drafts WHERE edition_date = ? AND kind = \'brief\'').get(bjDate);
        if (!existing) {
          generateBriefing({ store });
          lastBriefDate = bjDate;
        }
      }
    } catch (err) {
      onEvent({ stage: 'error', message: `定时采集异常: ${err?.message || err}` });
    } finally {
      running = false;
    }
  }

  function start() {
    if (timer) return;
    const cfg = store.getSetting('scheduler', { enabled: false, intervalMinutes: 30 });
    const ms = Math.max(5, Number(cfg.intervalMinutes || 30)) * 60 * 1000;
    timer = setInterval(tick, ms);
    timer.unref?.();
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return {
    start,
    stop,
    tick,
    status() {
      const cfg = store.getSetting('scheduler', { enabled: false, intervalMinutes: 30 });
      return {
        enabled: Boolean(cfg.enabled),
        intervalMinutes: Number(cfg.intervalMinutes || 30),
        running,
        lastRunAt
      };
    }
  };
}

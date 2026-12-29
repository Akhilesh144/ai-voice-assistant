// J.A.R.V.I.S. Browser Control Bridge — Manifest V3 Service Worker (v2.0)
// Always queries chrome.tabs.query({}) fresh across ALL accessible windows.

function extractDomain(urlStr) {
  try {
    return new URL(urlStr).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
}

function getTabEffectiveUrl(t) {
  return (t.url || t.pendingUrl || '').trim();
}

function isJarvisUrl(urlStr) {
  if (!urlStr) return false;
  return (
    urlStr.startsWith('http://localhost:8000') ||
    urlStr.startsWith('http://127.0.0.1:8000') ||
    /^https:\/\/[^/]*jarvis[^/]*\.vercel\.app/i.test(urlStr)
  );
}

function tabLabel(t) {
  const url = getTabEffectiveUrl(t);
  const title = (t.title || '').trim();
  if (title && title !== url) return title;
  const dom = extractDomain(url);
  return dom || url || 'New Tab';
}

function scoreTabMatch(t, query) {
  const q = query.toLowerCase().trim();
  if (!q) return 0;
  const title = (t.title || '').toLowerCase();
  const url = (t.url || '').toLowerCase();
  const pending = (t.pendingUrl || '').toLowerCase();
  const domain = extractDomain(url || pending);

  let score = 0;
  if (domain === q || domain.startsWith(q + '.')) score += 100;
  else if (domain.includes(q)) score += 75;

  if (title === q) score += 90;
  else if (title.startsWith(q)) score += 65;
  else if (title.includes(q)) score += 50;

  if (url.includes(q) || pending.includes(q)) score += 40;

  // Slightly boost currently unvisited/inactive matches only as tie-breaker if query matches equally
  if (score > 0 && t.active) score -= 2;
  return score;
}

async function getAllTabsSorted() {
  // Always fresh across ALL accessible windows — never cached!
  const tabs = await chrome.tabs.query({});
  tabs.sort((a, b) => (a.windowId - b.windowId) || (a.index - b.index));
  return tabs;
}

async function getContentTargetTab() {
  const allTabs = await getAllTabsSorted();
  const currentWin = await chrome.windows.getLastFocused({ populate: false }).catch(() => null);
  const activeInWin = allTabs.find((t) => t.active && (!currentWin || t.windowId === currentWin.id));
  if (activeInWin && !isJarvisUrl(getTabEffectiveUrl(activeInWin))) {
    return activeInWin;
  }
  const candidates = allTabs.filter((t) => {
    const u = getTabEffectiveUrl(t);
    return /^https?:\/\//.test(u) && !isJarvisUrl(u);
  });
  candidates.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  return candidates[0] || activeInWin || null;
}

async function activateAndVerify(tab) {
  await chrome.tabs.update(tab.id, { active: true });
  if (tab.windowId !== undefined) {
    await chrome.windows.update(tab.windowId, { focused: true });
  }
  // Verify activation actually succeeded before claiming success
  const verified = await chrome.tabs.get(tab.id);
  const ok = Boolean(verified && verified.active);
  return { ok, tab: verified };
}

const VALID_ACTIONS = new Set([
  'open_or_switch',
  'open_url',
  'new_tab',
  'list_tabs',
  'switch_window',
  'switch_tab',
  'close_tab',
  'reload',
  'back',
  'forward',
  'scroll',
  'click',
  'read_page',
]);

function isSafeHttpUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

async function handleAction(action) {
  if (!action || typeof action !== 'object' || !action.type) {
    return { ok: false, error: 'Missing browser action type.' };
  }
  if (!VALID_ACTIONS.has(action.type)) {
    return { ok: false, error: `Unsupported browser action: ${action.type}` };
  }

  switch (action.type) {
    case 'open_or_switch': {
      // Query ALL open tabs across ALL accessible windows — no cache, no history!
      const allTabs = await getAllTabsSorted();
      const matchKey = (action.match || '').toLowerCase().trim();
      const query = (action.query || action.label || '').toLowerCase().trim();

      let existing = null;
      if (matchKey) {
        existing = allTabs.find((t) => {
          const u = getTabEffectiveUrl(t).toLowerCase();
          return u.includes(matchKey);
        });
      }
      if (!existing && query && !matchKey.includes('/')) {
        const scored = allTabs
          .map((t) => ({ tab: t, score: scoreTabMatch(t, query) }))
          .filter((x) => x.score >= 50)
          .sort((a, b) => b.score - a.score);
        existing = scored[0]?.tab || null;
      }

      if (existing) {
        const { ok, tab: verified } = await activateAndVerify(existing);
        if (!ok) {
          return { ok: false, error: `Found ${action.label || query}, but could not activate its tab.` };
        }
        return {
          ok: true,
          reused: true,
          tabId: verified.id,
          windowId: verified.windowId,
          message: `Switched to existing tab: ${action.label || tabLabel(verified)}.`,
        };
      }

      // Not open anywhere — validate URL, create a new tab, and verify!
      if (!action.url || !isSafeHttpUrl(action.url)) {
        return { ok: false, error: `Invalid or missing URL to open ${action.label || query}.` };
      }
      const created = await chrome.tabs.create({ url: action.url, active: true });
      const verified = await chrome.tabs.get(created.id);
      if (!verified) {
        return { ok: false, error: `Failed to open ${action.label || action.url}.` };
      }
      return {
        ok: true,
        reused: false,
        tabId: verified.id,
        windowId: verified.windowId,
        message: `Opened ${action.label || tabLabel(verified)}.`,
      };
    }

    case 'open_url': {
      if (!action.url || !isSafeHttpUrl(action.url)) {
        return { ok: false, error: 'Invalid URL for open_url action.' };
      }
      const tab = await chrome.tabs.create({ url: action.url, active: true });
      const verified = await chrome.tabs.get(tab.id);
      return { ok: true, message: `Opened ${tabLabel(verified)}.`, tabId: tab.id };
    }

    case 'new_tab': {
      const tab = await chrome.tabs.create({ active: true });
      return { ok: true, message: 'Opened a new tab.', tabId: tab.id };
    }

    case 'list_tabs': {
      const tabs = await getAllTabsSorted();
      const windowIds = [...new Set(tabs.map((t) => t.windowId))];
      const summary = tabs.map((t, idx) => {
        const flags = [];
        if (t.active) flags.push('active');
        if (t.discarded) flags.push('unloaded');
        if (!t.lastAccessed) flags.push('unvisited');
        return {
          number: idx + 1,
          windowNumber: windowIds.indexOf(t.windowId) + 1,
          id: t.id,
          title: tabLabel(t),
          url: getTabEffectiveUrl(t),
          active: Boolean(t.active),
          discarded: Boolean(t.discarded),
          status: t.status || '',
          flags,
        };
      });
      const text = summary.length
        ? summary
            .map((t) => {
              const winTag = windowIds.length > 1 ? `[W${t.windowNumber}] ` : '';
              const flagTag = t.flags.length ? ` (${t.flags.join(', ')})` : '';
              return `${t.number}. ${winTag}${t.title}${flagTag}`;
            })
            .join('\n')
        : 'No open tabs found.';
      return {
        ok: true,
        tabs: summary,
        windowCount: windowIds.length,
        message: `You have ${summary.length} open tab${summary.length === 1 ? '' : 's'} across ${windowIds.length} window${windowIds.length === 1 ? '' : 's'}:\n${text}`,
      };
    }

    case 'switch_window': {
      const wins = await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] });
      if (wins.length < 2) {
        return { ok: false, error: 'Only one browser window is currently open.' };
      }
      const focusedIdx = wins.findIndex((w) => w.focused);
      const nextWin = wins[(focusedIdx + 1) % wins.length];
      await chrome.windows.update(nextWin.id, { focused: true });
      const activeTab = (nextWin.tabs || []).find((t) => t.active);
      return {
        ok: true,
        message: `Switched to the other browser window${activeTab ? `: ${tabLabel(activeTab)}` : '.'}`,
      };
    }

    case 'switch_tab': {
      const allTabs = await getAllTabsSorted();
      if (!allTabs.length) return { ok: false, error: 'No open tabs found.' };

      const focusedWin = await chrome.windows.getLastFocused({ populate: false }).catch(() => null);
      const sameWinTabs = focusedWin
        ? allTabs.filter((t) => t.windowId === focusedWin.id).sort((a, b) => a.index - b.index)
        : allTabs;

      let target = null;
      let extraNote = '';

      if (action.direction === 'next' || action.direction === 'prev') {
        // Strictly follow actual browser tab order in the current window
        const curIdx = sameWinTabs.findIndex((t) => t.active);
        const step = action.direction === 'next' ? 1 : -1;
        target = sameWinTabs[(curIdx + step + sameWinTabs.length) % sameWinTabs.length];
      } else if (action.mode === 'unvisited') {
        // Find background/unloaded/discarded/unvisited tabs
        const unvisited = allTabs.filter((t) => !t.active && (t.discarded || t.status === 'unloaded' || !t.lastAccessed));
        if (unvisited.length) {
          target = unvisited[0];
        } else {
          // Fallback to least recently accessed non-active tab
          const others = allTabs.filter((t) => !t.active);
          if (others.length) {
            others.sort((a, b) => (a.lastAccessed || 0) - (b.lastAccessed || 0));
            target = others[0];
            extraNote = ' (oldest inactive tab)';
          }
        }
      } else if (typeof action.index === 'number') {
        // Prefer 1-based position in the active window; fall back to global list if out of range
        target = sameWinTabs[action.index - 1] || allTabs[action.index - 1] || null;
        if (!target) {
          return { ok: false, error: `Tab #${action.index} does not exist. You have ${allTabs.length} open tab${allTabs.length === 1 ? '' : 's'}.` };
        }
      } else if (action.query) {
        const scored = allTabs
          .map((t) => ({ tab: t, score: scoreTabMatch(t, action.query) }))
          .filter((item) => item.score > 0)
          .sort((a, b) => b.score - a.score);

        if (!scored.length) {
          return { ok: false, error: `No open tab matches "${action.query}".` };
        }
        target = scored[0].tab;
        if (scored.length > 1) {
          const sameScore = scored.filter((s) => s.score === scored[0].score);
          if (sameScore.length > 1) {
            // Prefer inactive/unvisited match when multiple tabs are identical
            target = (sameScore.find((s) => !s.tab.active) || sameScore[0]).tab;
            extraNote = ` (${scored.length} matching tabs found — picked this one)`;
          }
        }
      }

      if (!target) return { ok: false, error: 'Could not find a matching tab.' };

      const { ok, tab: verified } = await activateAndVerify(target);
      if (!ok) {
        return { ok: false, error: `Could not verify activation of "${tabLabel(target)}".` };
      }
      const reloadHint = target.discarded ? ' (loading suspended tab)' : '';
      return {
        ok: true,
        tabId: verified.id,
        windowId: verified.windowId,
        message: `Switched to: ${tabLabel(verified)}${reloadHint}${extraNote}`,
      };
    }

    case 'close_tab': {
      const allTabs = await getAllTabsSorted();
      let target = null;
      if (action.query) {
        const scored = allTabs
          .map((t) => ({ tab: t, score: scoreTabMatch(t, action.query) }))
          .filter((x) => x.score > 0)
          .sort((a, b) => b.score - a.score);
        target = scored[0]?.tab || null;
      } else {
        target = await getContentTargetTab();
      }
      if (!target) return { ok: false, error: 'No matching tab to close.' };
      const label = tabLabel(target);
      await chrome.tabs.remove(target.id);
      return { ok: true, message: `Closed tab: ${label}` };
    }

    case 'reload': {
      const target = await getContentTargetTab();
      if (!target) return { ok: false, error: 'No active tab to reload.' };
      await chrome.tabs.reload(target.id);
      return { ok: true, message: `Reloaded: ${tabLabel(target)}` };
    }

    case 'back': {
      const target = await getContentTargetTab();
      if (!target) return { ok: false, error: 'No active tab.' };
      await chrome.tabs.goBack(target.id);
      return { ok: true, message: 'Navigated back.' };
    }

    case 'forward': {
      const target = await getContentTargetTab();
      if (!target) return { ok: false, error: 'No active tab.' };
      await chrome.tabs.goForward(target.id);
      return { ok: true, message: 'Navigated forward.' };
    }

    case 'scroll': {
      const target = await getContentTargetTab();
      if (!target) return { ok: false, error: 'No webpage tab to scroll.' };
      const dir = action.direction || 'down';
      await chrome.scripting.executeScript({
        target: { tabId: target.id },
        args: [dir],
        func: (direction) => {
          if (direction === 'top') window.scrollTo({ top: 0, behavior: 'smooth' });
          else if (direction === 'bottom') window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
          else if (direction === 'up') window.scrollBy({ top: -window.innerHeight * 0.75, behavior: 'smooth' });
          else window.scrollBy({ top: window.innerHeight * 0.75, behavior: 'smooth' });
        },
      });
      return { ok: true, message: `Scrolled ${dir} on ${tabLabel(target)}.` };
    }

    case 'click': {
      const target = await getContentTargetTab();
      const effUrl = target ? getTabEffectiveUrl(target) : '';
      if (!target || !/^https?:\/\//.test(effUrl)) {
        return { ok: false, error: 'Open a regular webpage in another tab to click elements.' };
      }
      const query = (action.target || '').trim().toLowerCase();
      if (!query) return { ok: false, error: 'Missing element name to click.' };
      const results = await chrome.scripting.executeScript({
        target: { tabId: target.id },
        args: [query],
        func: (q) => {
          const candidates = Array.from(document.querySelectorAll('a, button, [role="button"], input[type="submit"], input[type="button"]'));
          const match = candidates.find((el) => {
            const label = (el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('title') || '').trim().toLowerCase();
            return label === q || label.includes(q);
          });
          if (!match) return { found: false };
          match.scrollIntoView({ behavior: 'smooth', block: 'center' });
          match.click();
          const text = (match.innerText || match.value || match.getAttribute('aria-label') || q).trim().slice(0, 60);
          return { found: true, text };
        },
      });
      const res = results?.[0]?.result;
      if (!res?.found) return { ok: false, error: `Could not find a clickable element matching '${action.target}'.` };
      return { ok: true, message: `Clicked "${res.text}" on ${tabLabel(target)}.` };
    }

    case 'read_page': {
      const target = await getContentTargetTab();
      const effUrl = target ? getTabEffectiveUrl(target) : '';
      if (!target || !/^https?:\/\//.test(effUrl)) {
        return { ok: false, error: 'Open a regular webpage in another tab so I can read it.' };
      }
      const results = await chrome.scripting.executeScript({
        target: { tabId: target.id },
        func: () => {
          const text = (document.body?.innerText || '').replace(/\s+/g, ' ').trim();
          return { title: document.title || '', url: location.href, text: text.slice(0, 12000) };
        },
      });
      const data = results?.[0]?.result;
      if (!data || !data.text) return { ok: false, error: 'Could not extract readable text from that page.' };
      return { ok: true, title: data.title, url: data.url, text: data.text, summarize: Boolean(action.summarize) };
    }

    default:
      return { ok: false, error: `Unsupported browser action: ${action.type}` };
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'JARVIS_ACTION') {
    handleAction(msg.action)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'Action failed.' }));
    return true;
  }
});

// JARVIS Browser Control Bridge — Manifest V3 Service Worker

const JARVIS_APP_URLS = [
  'http://localhost:8000',
  'http://127.0.0.1:8000',
  'https://jarvis-ai-assistant-xi-green.vercel.app',
];

function isJarvisAppUrl(url = '') {
  return JARVIS_APP_URLS.some((appUrl) => url.startsWith(appUrl));
}

async function getTargetTab() {
  // Prefer the most recently active non-JARVIS tab so commands like "read this page"
  // and "scroll down" act on the content tab the user is looking at.
  const allTabs = await chrome.tabs.query({ currentWindow: true });
  const active = allTabs.find((t) => t.active);
  if (active && active.url && !isJarvisAppUrl(active.url)) {
    return active;
  }
  const others = allTabs
    .filter((t) => t.url && /^https?:\/\//.test(t.url) && !isJarvisAppUrl(t.url))
    .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  return others[0] || active || null;
}

async function handleAction(action) {
  if (!action || !action.type) {
    return { ok: false, error: 'Missing action type' };
  }

  switch (action.type) {
    case 'open_url': {
      const tab = await chrome.tabs.create({ url: action.url, active: true });
      return { ok: true, message: `Opened ${action.url}`, tabId: tab.id };
    }

    case 'new_tab': {
      const tab = await chrome.tabs.create({ active: true });
      return { ok: true, message: 'Opened a new tab.', tabId: tab.id };
    }

    case 'list_tabs': {
      const tabs = await chrome.tabs.query({ currentWindow: true });
      const summary = tabs.map((t, idx) => ({
        index: idx + 1,
        id: t.id,
        title: t.title || 'Untitled',
        url: t.url || '',
        active: Boolean(t.active),
      }));
      const text = summary.length
        ? summary.map((t) => `${t.index}. ${t.title}${t.active ? ' (active)' : ''}`).join('\n')
        : 'No tabs open.';
      return { ok: true, tabs: summary, message: `You have ${summary.length} open tabs:\n${text}` };
    }

    case 'switch_tab': {
      const tabs = await chrome.tabs.query({ currentWindow: true });
      if (!tabs.length) return { ok: false, error: 'No tabs available.' };
      let target = null;

      if (action.direction === 'next' || action.direction === 'prev') {
        const curIdx = tabs.findIndex((t) => t.active);
        const step = action.direction === 'next' ? 1 : -1;
        target = tabs[(curIdx + step + tabs.length) % tabs.length];
      } else if (typeof action.index === 'number') {
        target = tabs[action.index - 1] || null;
      } else if (action.query) {
        const q = action.query.toLowerCase();
        target = tabs.find(
          (t) => (t.title || '').toLowerCase().includes(q) || (t.url || '').toLowerCase().includes(q)
        );
      }

      if (!target) return { ok: false, error: 'Could not find a matching tab.' };
      await chrome.tabs.update(target.id, { active: true });
      if (target.windowId) await chrome.windows.update(target.windowId, { focused: true });
      return { ok: true, message: `Switched to: ${target.title || target.url}` };
    }

    case 'close_tab': {
      const tabs = await chrome.tabs.query({ currentWindow: true });
      let target = null;
      if (action.query) {
        const q = action.query.toLowerCase();
        target = tabs.find(
          (t) => (t.title || '').toLowerCase().includes(q) || (t.url || '').toLowerCase().includes(q)
        );
      } else {
        target = await getTargetTab();
      }
      if (!target) return { ok: false, error: 'No matching tab to close.' };
      await chrome.tabs.remove(target.id);
      return { ok: true, message: `Closed tab: ${target.title || target.url}` };
    }

    case 'reload': {
      const target = await getTargetTab();
      if (!target) return { ok: false, error: 'No active tab to reload.' };
      await chrome.tabs.reload(target.id);
      return { ok: true, message: `Reloaded: ${target.title || target.url}` };
    }

    case 'back': {
      const target = await getTargetTab();
      if (!target) return { ok: false, error: 'No active tab.' };
      await chrome.tabs.goBack(target.id);
      return { ok: true, message: 'Navigated back.' };
    }

    case 'forward': {
      const target = await getTargetTab();
      if (!target) return { ok: false, error: 'No active tab.' };
      await chrome.tabs.goForward(target.id);
      return { ok: true, message: 'Navigated forward.' };
    }

    case 'scroll': {
      const target = await getTargetTab();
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
      return { ok: true, message: `Scrolled ${dir} on ${target.title || 'the page'}.` };
    }

    case 'click': {
      const target = await getTargetTab();
      if (!target || !target.url || !/^https?:\/\//.test(target.url)) {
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
      return { ok: true, message: `Clicked "${res.text}" on ${target.title || 'the page'}.` };
    }

    case 'read_page': {
      const target = await getTargetTab();
      if (!target) return { ok: false, error: 'Open a webpage in another tab first so I can read it.' };
      if (!target.url || !/^https?:\/\//.test(target.url)) {
        return { ok: false, error: 'Browser internal pages cannot be read for security reasons.' };
      }
      const results = await chrome.scripting.executeScript({
        target: { tabId: target.id },
        func: () => {
          const text = (document.body?.innerText || '').replace(/\s+/g, ' ').trim();
          return {
            title: document.title || '',
            url: location.href,
            text: text.slice(0, 12000),
          };
        },
      });
      const data = results?.[0]?.result;
      if (!data || !data.text) {
        return { ok: false, error: 'Could not extract readable text from that page.' };
      }
      return {
        ok: true,
        title: data.title,
        url: data.url,
        text: data.text,
        summarize: Boolean(action.summarize),
        message: `Extracted content from "${data.title}".`,
      };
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
    return true; // keep async response channel open
  }
});

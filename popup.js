const countryEl = document.getElementById('country');
const scrollDepthEl = document.getElementById('scrollDepth');
const scrollDelayEl = document.getElementById('scrollDelay');
const keywordsEl = document.getElementById('keywords');
const exactMatchEl = document.getElementById('exactMatch');
const closeTabsEl = document.getElementById('closeTabs');
const autoDownloadMediaEl = document.getElementById('autoDownloadMedia');
const includeVideosEl = document.getElementById('includeVideos');
const startBtn = document.getElementById('startBtn');
const scrapeCurrentBtn = document.getElementById('scrapeCurrentBtn');
const stopBtn = document.getElementById('stopBtn');
const statusBox = document.getElementById('statusBox');
const adCountEl = document.getElementById('adCount');
const imgCountEl = document.getElementById('imgCount');
const vidCountEl = document.getElementById('vidCount');
const outputEl = document.getElementById('output');
const downloadPackBtn = document.getElementById('downloadPackBtn');
const copyUrlsBtn = document.getElementById('copyUrlsBtn');
const copyAiPromptBtn = document.getElementById('copyAiPromptBtn');
const csvBtn = document.getElementById('csvBtn');
const clearBtn = document.getElementById('clearBtn');

let currentAds = [];

function renderState(data) {
  if (data.settings) {
    countryEl.value = data.settings.country || 'US';
    scrollDepthEl.value = data.settings.scrollDepth ?? 8;
    scrollDelayEl.value = data.settings.scrollDelay ?? 3;
    keywordsEl.value = data.settings.keywordsText || '';
    exactMatchEl.checked = data.settings.exactMatch ?? true;
    closeTabsEl.checked = data.settings.closeTabs ?? true;
    autoDownloadMediaEl.checked = data.settings.autoDownloadMedia ?? true;
    includeVideosEl.checked = data.settings.includeVideos ?? true;
  }

  const running = Boolean(data.isRunning);
  startBtn.disabled = running;
  scrapeCurrentBtn.disabled = running;
  stopBtn.disabled = !running;

  statusBox.innerHTML = `Status: <strong>${data.status || 'Idle'}</strong>`;

  currentAds = data.ads || [];
  let totalImgs = 0;
  let totalVids = 0;
  currentAds.forEach(ad => {
    totalImgs += (ad.images || []).length;
    totalVids += (ad.videos || []).length;
  });

  adCountEl.textContent = `${currentAds.length} Ads`;
  imgCountEl.textContent = `${totalImgs} Imgs`;
  vidCountEl.textContent = `${totalVids} Vids`;

  outputEl.value = currentAds
    .map(ad => `[${ad.advertiser || 'Unknown'}] ${ad.url || '(No external URL)'} (${(ad.images||[]).length} img, ${(ad.videos||[]).length} vid)`)
    .join('\n');
}

chrome.storage.local.get(['settings', 'isRunning', 'status', 'ads'], renderState);

chrome.storage.onChanged.addListener(() => {
  chrome.storage.local.get(['isRunning', 'status', 'ads'], (data) => {
    renderState(data);
  });
});

function getSettings() {
  const keywordsText = keywordsEl.value.trim();
  const keywords = keywordsText.split(/\r?\n/).map(k => k.trim()).filter(Boolean);
  return {
    country: countryEl.value,
    scrollDepth: Math.max(1, parseInt(scrollDepthEl.value, 10) || 8),
    scrollDelay: Math.max(1, parseFloat(scrollDelayEl.value) || 3),
    keywordsText,
    keywords,
    exactMatch: exactMatchEl.checked,
    closeTabs: closeTabsEl.checked,
    autoDownloadMedia: autoDownloadMediaEl.checked,
    includeVideos: includeVideosEl.checked
  };
}

startBtn.addEventListener('click', () => {
  const settings = getSettings();
  if (settings.keywords.length === 0) {
    statusBox.innerHTML = 'Status: <strong style="color:#064e3b;">Please enter at least 1 keyword.</strong>';
    return;
  }

  chrome.storage.local.set({ settings }, () => {
    chrome.runtime.sendMessage({
      type: 'START_SCRAPE',
      payload: settings
    });
  });
});

scrapeCurrentBtn.addEventListener('click', () => {
  const settings = getSettings();
  chrome.storage.local.set({ settings }, () => {
    chrome.runtime.sendMessage({
      type: 'SCRAPE_CURRENT_TAB',
      payload: settings
    });
  });
});

stopBtn.addEventListener('click', () => {
  chrome.storage.local.set({ isRunning: false, status: 'Stopped.' });
  chrome.runtime.sendMessage({ type: 'STOP_SCRAPE' }).catch(() => {});
});

downloadPackBtn.addEventListener('click', () => {
  if (!currentAds.length) {
    statusBox.innerHTML = 'Status: <strong>No scraped ads yet to download.</strong>';
    return;
  }
  const settings = getSettings();
  chrome.runtime.sendMessage({
    type: 'DOWNLOAD_AI_PACK',
    payload: { includeVideos: settings.includeVideos }
  });
});

copyUrlsBtn.addEventListener('click', async () => {
  const urls = [...new Set(currentAds.map(a => a.url).filter(Boolean))];
  if (!urls.length) return;
  await navigator.clipboard.writeText(urls.join('\n'));
  copyUrlsBtn.textContent = 'Copied!';
  setTimeout(() => (copyUrlsBtn.textContent = 'Copy URLs'), 1500);
});

copyAiPromptBtn.addEventListener('click', async () => {
  if (!currentAds.length) return;
  const md = currentAds.map((ad, idx) => {
    return [
      `### Ad ${idx + 1}: ${ad.advertiser} (Library ID: ${ad.libraryId})`,
      `- **Keyword:** ${ad.keyword}`,
      `- **Started:** ${ad.startedRunning || 'N/A'}`,
      `- **Landing Page:** ${ad.url || 'None'}`,
      `- **Headline:** ${ad.headline || 'N/A'}`,
      `- **Folder:** Meta_Ad_Library/${ad.folderPath}/`,
      `- **Caption:**`,
      `> ${(ad.caption || 'No caption').replace(/\n/g, '\n> ')}`
    ].join('\n');
  }).join('\n\n---\n\n');

  await navigator.clipboard.writeText(md);
  copyAiPromptBtn.textContent = 'Copied!';
  setTimeout(() => (copyAiPromptBtn.textContent = 'Copy AI Markdown'), 1500);
});

csvBtn.addEventListener('click', () => {
  if (!currentAds.length) return;
  const escapeCsv = (str) => `"${String(str || '').replace(/"/g, '""')}"`;
  const rows = [['Keyword', 'Advertiser', 'Library ID', 'Started Running', 'Landing URL', 'Headline', 'Caption', 'Folder Path', 'Image URLs', 'Video URLs']];
  currentAds.forEach(ad => {
    rows.push([
      ad.keyword,
      ad.advertiser,
      ad.libraryId,
      ad.startedRunning,
      ad.url,
      ad.headline,
      ad.caption,
      `Meta_Ad_Library/${ad.folderPath}/`,
      (ad.images || []).join(' | '),
      (ad.videos || []).join(' | ')
    ]);
  });
  const csvContent = rows.map(row => row.map(escapeCsv).join(',')).join('\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `meta-ads-ai-dataset-${Date.now()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
});

clearBtn.addEventListener('click', () => {
  chrome.storage.local.set({ ads: [], status: 'Cleared' });
});

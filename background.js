let shouldStop = false;

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'START_SCRAPE') {
    shouldStop = false;
    runScrape(msg.payload);
  } else if (msg.type === 'STOP_SCRAPE') {
    shouldStop = true;
    chrome.storage.local.set({ isRunning: false, status: 'Stopped by user.' });
  } else if (msg.type === 'SCRAPE_CURRENT_TAB') {
    shouldStop = false;
    scrapeActiveTab(msg.payload || {});
  } else if (msg.type === 'DOWNLOAD_AI_PACK') {
    shouldStop = false;
    downloadAiPackFromStorage(msg.payload || {});
  }
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function slugify(str, maxLen = 42) {
  return String(str || 'unknown')
    .toLowerCase()
    .replace(/https?:\/\//g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, maxLen) || 'item';
}

function getFileExt(url, fallback) {
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    if (pathname.endsWith('.mp4')) return 'mp4';
    if (pathname.endsWith('.webm')) return 'webm';
    if (pathname.endsWith('.png')) return 'png';
    if (pathname.endsWith('.webp')) return 'webp';
    if (pathname.endsWith('.gif')) return 'gif';
    if (pathname.endsWith('.jpeg') || pathname.endsWith('.jpg')) return 'jpg';
  } catch {}
  return fallback;
}

function downloadDataUrl(content, mimeType, filename) {
  return new Promise((resolve) => {
    const dataUrl = `data:${mimeType};charset=utf-8,` + encodeURIComponent(content);
    chrome.downloads.download(
      { url: dataUrl, filename, conflictAction: 'overwrite', saveAs: false },
      () => resolve()
    );
  });
}

function downloadBinaryUrl(url, filename) {
  return new Promise((resolve) => {
    chrome.downloads.download(
      { url, filename, conflictAction: 'uniquify', saveAs: false },
      (downloadId) => {
        if (chrome.runtime.lastError || !downloadId) {
          resolve(false);
        } else {
          resolve(true);
        }
      }
    );
  });
}

function waitForTabLoad(tabId, timeoutMs = 25000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    }, timeoutMs);

    function listener(updatedTabId, info) {
      if (updatedTabId === tabId && info.status === 'complete') {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }
    chrome.tabs.onUpdated.addListener(listener);
  });
}

function pageWorker(mode, depth, delaySec, kw, kwIndex, kwTotal) {
  const wait = (ms) => new Promise(r => setTimeout(r, ms));

  function updateHud(text, showStop = true) {
    let hud = document.getElementById('__meta_scraper_hud__');
    if (!hud) {
      hud = document.createElement('div');
      hud.id = '__meta_scraper_hud__';
      hud.style.cssText = [
        'position:fixed', 'bottom:18px', 'right:18px', 'z-index:2147483647',
        'background:linear-gradient(135deg,#064e3b,#047857)', 'color:#ffffff',
        'border:2px solid #34d399', 'border-radius:12px', 'padding:12px 15px',
        'font-family:system-ui,-apple-system,sans-serif', 'font-size:13px',
        'box-shadow:0 10px 25px rgba(6,78,59,0.45)',
        'display:flex', 'align-items:center', 'gap:12px', 'max-width:440px'
      ].join(';');
      document.body.appendChild(hud);
    }
    hud.innerHTML = `<div style="line-height:1.35;">
      <div style="font-weight:800;color:#a7f3d0;font-size:11.5px;text-transform:uppercase;letter-spacing:0.4px;">Meta Ad Scraper v1.7</div>
      <div id="__meta_hud_msg__" style="color:#ffffff;">${text}</div>
    </div>` + (showStop ? `<button id="__meta_hud_stop__" style="background:#ffffff;color:#064e3b;border:2px solid #6ee7b7;border-radius:7px;padding:6px 11px;font-weight:800;cursor:pointer;">STOP</button>` : '');

    const stopBtn = document.getElementById('__meta_hud_stop__');
    if (stopBtn) {
      stopBtn.onclick = () => {
        window.__metaScraperAbort = true;
        stopBtn.textContent = 'Stopping...';
        stopBtn.disabled = true;
        chrome.runtime.sendMessage({ type: 'STOP_SCRAPE' }).catch(() => {});
      };
    }
  }

  function extractCardsNow() {
    const cards = document.querySelectorAll('div._7jyh');
    const results = [];
    const seenKeys = new Set();

    cards.forEach((card, index) => {
      // Find outer wrapper for Library ID and Started date
      let wrapper = card;
      for (let up = 0; up < 6; up++) {
        if (wrapper.parentElement && (wrapper.parentElement.innerText || '').includes('Library ID:')) {
          wrapper = wrapper.parentElement;
          break;
        }
        if (wrapper.parentElement) wrapper = wrapper.parentElement;
      }

      const metaText = wrapper.innerText || '';
      const libMatch = metaText.match(/Library ID:\s*(\d+)/i);
      const libraryId = libMatch ? libMatch[1] : `ad_${Date.now()}_${index}`;

      const dateMatch = metaText.match(/Started running on\s+([^\n]+)/i);
      const startedRunning = dateMatch ? dateMatch[1].trim() : '';

      // Advertiser name
      const advLink = card.querySelector('a[href*="facebook.com/"] span') || card.querySelector('a[href*="facebook.com/"]');
      const advertiser = (advLink?.innerText || 'Unknown Advertiser').trim();

      // Primary caption text (expand "See more" inside card first if collapsed)
      const capContainer = card.querySelector('div._7jyr');
      const caption = (capContainer?.innerText || '').trim();

      // Headline & footer description from link preview box
      const headlineEl = card.querySelector('div._4ik4._4ik5');
      let headline = '';
      const previewTitles = card.querySelectorAll('a[target="_blank"] div._4ik4');
      if (previewTitles.length > 1) {
        headline = (previewTitles[1]?.innerText || '').trim();
      } else if (headlineEl && !capContainer?.contains(headlineEl)) {
        headline = (headlineEl.innerText || '').trim();
      }

      // External landing page URL
      let landingUrl = '';
      const anchors = card.querySelectorAll('a[href]');
      for (const a of anchors) {
        let href = a.href || '';
        if (href.includes('l.facebook.com/l.php')) {
          try { href = new URL(href).searchParams.get('u') || href; } catch {}
        }
        if (!href.startsWith('http')) continue;
        if (/facebook\.com|fb\.me|metastatus\.com|instagram\.com|whatsapp\.com|meta\.com/i.test(href)) continue;
        try {
          const u = new URL(href);
          u.searchParams.delete('fbclid');
          href = u.toString();
        } catch {}
        landingUrl = href;
        break;
      }

      // Creative Videos
      const videos = [];
      const videoPosters = [];
      card.querySelectorAll('video').forEach((v) => {
        const vSrc = v.currentSrc || v.src || '';
        if (vSrc && vSrc.startsWith('http') && !videos.includes(vSrc)) {
          videos.push(vSrc);
        }
        if (v.poster && v.poster.startsWith('http') && !videoPosters.includes(v.poster)) {
          videoPosters.push(v.poster);
        }
      });

      // Creative Images (exclude profile avatar _8nqq and tiny 50x50/60x60 thumbnails)
      const images = [];
      card.querySelectorAll('img').forEach((im) => {
        if (im.classList.contains('_8nqq')) return;
        const src = im.src || '';
        if (!src.startsWith('http')) return;
        if (/static\.xx\.fbcdn\.net|rsrc\.php|_s50x50|_s60x60/i.test(src)) return;
        if (!images.includes(src)) {
          images.push(src);
        }
      });

      // If it's a video ad with no direct mp4 URL exposed yet, keep poster as fallback image
      if (videos.length === 0 && images.length === 0 && videoPosters.length > 0) {
        images.push(...videoPosters);
      }

      const uniqueKey = libraryId !== '' ? libraryId : `${advertiser}_${landingUrl}_${index}`;
      if (!seenKeys.has(uniqueKey)) {
        seenKeys.add(uniqueKey);
        results.push({
          keyword: kw,
          libraryId,
          advertiser,
          startedRunning,
          url: landingUrl,
          headline,
          caption,
          images,
          videos
        });
      }
    });

    return results;
  }

  function performScroll() {
    document.querySelectorAll('a, div[role="button"]').forEach((el) => {
      if (el.closest('div._7jyh')) return;
      const txt = (el.innerText || '').trim().toLowerCase();
      if (txt === 'see more' || txt === 'see more results') {
        el.click();
      }
    });

    const maxH = Math.max(
      document.body ? document.body.scrollHeight : 0,
      document.documentElement ? document.documentElement.scrollHeight : 0
    );
    window.scrollBy({ top: 1800, behavior: 'smooth' });
    setTimeout(() => {
      window.scrollTo(0, maxH);
      if (document.documentElement) document.documentElement.scrollTop = maxH;
      if (document.body) document.body.scrollTop = maxH;
    }, 350);
  }

  return (async () => {
    window.__metaScraperAbort = false;

    if (mode === 'current') {
      const ads = extractCardsNow();
      updateHud(`Scraped this tab: <b>${ads.length}</b> ads extracted!`, false);
      return { ads, aborted: false };
    }

    updateHud(`[${kwIndex}/${kwTotal}] Waiting for "${kw}" ads to render...`);
    for (let w = 0; w < 10; w++) {
      if (window.__metaScraperAbort) return { ads: extractCardsNow(), aborted: true };
      if (extractCardsNow().length > 0) break;
      await wait(1500);
    }

    for (let s = 1; s <= depth; s++) {
      if (window.__metaScraperAbort) break;
      const count = extractCardsNow().length;
      updateHud(`[${kwIndex}/${kwTotal}] "${kw}" — Scroll <b>${s}/${depth}</b> (${count} ads loaded)`);
      performScroll();
      await wait(delaySec * 1000);
    }

    const finalAds = extractCardsNow();
    updateHud(`[${kwIndex}/${kwTotal}] Finished "${kw}" — <b>${finalAds.length}</b> ads extracted!`, false);
    return { ads: finalAds, aborted: Boolean(window.__metaScraperAbort) };
  })();
}

function enrichAdFolderInfo(ad) {
  const kwSlug = slugify(ad.keyword, 32);
  const advSlug = slugify(ad.advertiser, 32);
  const idSlug = slugify(ad.libraryId, 28);
  const folderPath = `${kwSlug}/${advSlug}__${idSlug}`;
  return { ...ad, folderPath };
}

async function downloadAiPack(adsList, includeVideos = true) {
  if (!adsList || adsList.length === 0) return;

  await chrome.storage.local.set({
    isRunning: true,
    status: `Preparing AI Media Pack for ${adsList.length} ads...`
  });

  const masterDataset = [];
  const markdownSections = [
    `# Meta Ad Library AI Research Dataset`,
    `Generated: ${new Date().toISOString()}`,
    `Total Ads: ${adsList.length}`,
    `Folder Root: Downloads/Meta_Ad_Library/`,
    `---`
  ];

  for (let i = 0; i < adsList.length; i++) {
    if (shouldStop) break;

    const ad = enrichAdFolderInfo(adsList[i]);
    const baseDir = `Meta_Ad_Library/${ad.folderPath}`;
    const savedFiles = [];

    await chrome.storage.local.set({
      status: `Downloading [${i + 1}/${adsList.length}]: ${ad.advertiser} (${ad.libraryId})...`
    });

    // 1. Download Images
    const imgs = ad.images || [];
    for (let m = 0; m < imgs.length; m++) {
      if (shouldStop) break;
      const ext = getFileExt(imgs[m], 'jpg');
      const relPath = `${baseDir}/image_${m + 1}.${ext}`;
      const ok = await downloadBinaryUrl(imgs[m], relPath);
      if (ok) savedFiles.push(`image_${m + 1}.${ext}`);
      await sleep(140);
    }

    // 2. Download Videos (if enabled)
    const vids = includeVideos ? (ad.videos || []) : [];
    for (let v = 0; v < vids.length; v++) {
      if (shouldStop) break;
      const ext = getFileExt(vids[v], 'mp4');
      const relPath = `${baseDir}/video_${v + 1}.${ext}`;
      const ok = await downloadBinaryUrl(vids[v], relPath);
      if (ok) savedFiles.push(`video_${v + 1}.${ext}`);
      await sleep(180);
    }

    // 3. Save clean caption.txt inside the ad folder
    const captionTxt = [
      `ADVERTISER: ${ad.advertiser}`,
      `KEYWORD: ${ad.keyword}`,
      `LIBRARY ID: ${ad.libraryId}`,
      `STARTED RUNNING: ${ad.startedRunning || 'N/A'}`,
      `LANDING PAGE URL: ${ad.url || 'N/A'}`,
      `HEADLINE: ${ad.headline || 'N/A'}`,
      `SAVED MEDIA FILES: ${savedFiles.length ? savedFiles.join(', ') : 'None'}`,
      ``,
      `=== AD CAPTION / PRIMARY TEXT ===`,
      ad.caption || '(No caption text)'
    ].join('\n');

    await downloadDataUrl(captionTxt, 'text/plain', `${baseDir}/caption.txt`);
    await sleep(90);

    // 4. Save structured ad_data.json inside the ad folder
    const adJsonObj = {
      keyword: ad.keyword,
      advertiser: ad.advertiser,
      library_id: ad.libraryId,
      started_running: ad.startedRunning,
      landing_page_url: ad.url,
      headline: ad.headline,
      caption: ad.caption,
      folder_path: baseDir,
      local_media_files: savedFiles,
      source_image_urls: imgs,
      source_video_urls: ad.videos || []
    };

    await downloadDataUrl(JSON.stringify(adJsonObj, null, 2), 'application/json', `${baseDir}/ad_data.json`);
    await sleep(90);

    masterDataset.push(adJsonObj);

    markdownSections.push([
      `## ${i + 1}. ${ad.advertiser} (ID: ${ad.libraryId})`,
      `- **Search Keyword:** ${ad.keyword}`,
      `- **Started Running:** ${ad.startedRunning || 'N/A'}`,
      `- **Landing Page URL:** ${ad.url || 'None'}`,
      `- **Headline:** ${ad.headline || 'N/A'}`,
      `- **Local Folder:** \`${baseDir}/\``,
      `- **Local Media Files:** ${savedFiles.length ? savedFiles.map(f => '\`' + f + '\`').join(', ') : 'None'}`,
      ``,
      `**Ad Caption:**`,
      `> ${(ad.caption || 'No caption').replace(/\n/g, '\n> ')}`,
      ``,
      `---`
    ].join('\n'));
  }

  // 5. Save Master AI Files at root of Meta_Ad_Library/
  if (masterDataset.length > 0) {
    await downloadDataUrl(
      JSON.stringify(masterDataset, null, 2),
      'application/json',
      'Meta_Ad_Library/_AI_MASTER_DATASET.json'
    );
    await sleep(120);
    await downloadDataUrl(
      markdownSections.join('\n'),
      'text/markdown',
      'Meta_Ad_Library/_AI_MASTER_PROMPT_FEED.md'
    );
  }

  await chrome.storage.local.set({
    isRunning: false,
    status: shouldStop
      ? `Stopped download. Saved ${masterDataset.length} ad folders to Downloads/Meta_Ad_Library/.`
      : `Downloaded AI Pack! ${masterDataset.length} ads saved in Downloads/Meta_Ad_Library/.`
  });
}

async function downloadAiPackFromStorage({ includeVideos }) {
  const data = await chrome.storage.local.get(['ads']);
  await downloadAiPack(data.ads || [], includeVideos !== false);
}

async function scrapeActiveTab(settings) {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !tab.url?.includes('facebook.com/ads/library')) {
      await chrome.storage.local.set({ status: 'Open a Meta Ad Library tab first.' });
      return;
    }

    const existing = await chrome.storage.local.get(['ads']);
    const adsMap = new Map();
    (existing.ads || []).forEach(item => adsMap.set(item.libraryId, item));

    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      args: ['current', 1, 1, 'current_tab', 1, 1],
      func: pageWorker
    });

    const extracted = (result?.ads || []).map(enrichAdFolderInfo);
    extracted.forEach(item => {
      if (!adsMap.has(item.libraryId)) adsMap.set(item.libraryId, item);
    });

    const allAds = Array.from(adsMap.values());
    await chrome.storage.local.set({
      ads: allAds,
      status: `Scraped current tab! Found ${extracted.length} ads (Total: ${allAds.length}).`
    });

    if (settings.autoDownloadMedia && extracted.length > 0) {
      await downloadAiPack(extracted, settings.includeVideos !== false);
    }
  } catch (err) {
    await chrome.storage.local.set({ status: `Error: ${err.message}` });
  }
}

async function runScrape({ country, scrollDepth, scrollDelay, keywords, exactMatch, closeTabs, autoDownloadMedia, includeVideos }) {
  const existing = await chrome.storage.local.get(['ads']);
  const adsMap = new Map();
  (existing.ads || []).forEach(item => adsMap.set(item.libraryId, item));

  const newlyScrapedAds = [];
  let lastError = '';

  await chrome.storage.local.set({
    isRunning: true,
    status: `Starting (${keywords.length} keywords)...`
  });

  for (let i = 0; i < keywords.length; i++) {
    if (shouldStop) break;

    const rawKeyword = keywords[i];
    const query = exactMatch && !rawKeyword.startsWith('"') ? `"${rawKeyword}"` : rawKeyword;
    const searchType = exactMatch ? 'keyword_exact_phrase' : 'keyword_unordered';

    const url =
      `https://www.facebook.com/ads/library/?active_status=active&ad_type=all` +
      `&country=${encodeURIComponent(country)}` +
      `&is_targeted_country=false&media_type=all` +
      `&q=${encodeURIComponent(query)}` +
      `&search_type=${searchType}` +
      `&sort_data[direction]=desc&sort_data[mode]=total_impressions`;

    await chrome.storage.local.set({
      status: `[${i + 1}/${keywords.length}] Opening "${rawKeyword}"...`
    });

    let tab;
    let extractedCount = 0;
    try {
      tab = await chrome.tabs.create({ url, active: true });
      await waitForTabLoad(tab.id);
      await sleep(2500);

      if (shouldStop) break;

      await chrome.storage.local.set({
        status: `[${i + 1}/${keywords.length}] Scraping "${rawKeyword}" (watch bottom-right green badge)...`
      });

      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: ['scrape', scrollDepth, scrollDelay, rawKeyword, i + 1, keywords.length],
        func: pageWorker
      });

      const extracted = (result?.ads || []).map(enrichAdFolderInfo);
      extractedCount = extracted.length;

      extracted.forEach((item) => {
        if (!adsMap.has(item.libraryId)) {
          adsMap.set(item.libraryId, item);
          newlyScrapedAds.push(item);
        }
      });

      await chrome.storage.local.set({
        ads: Array.from(adsMap.values()),
        status: `[${i + 1}/${keywords.length}] Done "${rawKeyword}" (+${extractedCount} ads) — Total: ${adsMap.size}`
      });

      if (result?.aborted) {
        shouldStop = true;
        break;
      }
    } catch (err) {
      lastError = err.message;
      await chrome.storage.local.set({
        status: `[${i + 1}/${keywords.length}] Error on "${rawKeyword}": ${err.message}`
      });
    } finally {
      if (closeTabs && extractedCount > 0 && tab?.id) {
        chrome.tabs.remove(tab.id).catch(() => {});
      }
    }
  }

  if (!shouldStop && autoDownloadMedia && newlyScrapedAds.length > 0) {
    await downloadAiPack(newlyScrapedAds, includeVideos !== false);
    return;
  }

  const finalStatus = shouldStop
    ? `Stopped. Collected ${adsMap.size} unique ads.`
    : lastError && adsMap.size === 0
      ? `Error: ${lastError}`
      : `Finished! Collected ${adsMap.size} unique ads.`;

  await chrome.storage.local.set({
    isRunning: false,
    status: finalStatus
  });
}

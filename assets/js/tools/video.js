import { analytics } from '../analytics.js';
import { $, icon, toast, download, makeDropZone, fmtBytes } from '../utils.js';

/* ---------- FFmpeg loader (lazy) ---------- */
let _ffmpeg = null, _util = null;
let _ffmpegHandlersBound = false;
let _busy = false;
const _log = [];

async function loadFFmpeg(onProgress) {
  if (!_ffmpeg) {
    const [{ FFmpeg }, util] = await Promise.all([
      // Self-hosted: FFmpeg spawns a Worker from its own URL, which must be same-origin.
      import('../../vendor/ffmpeg/index.js'),
      import('https://cdn.jsdelivr.net/npm/@ffmpeg/util@0.12.1/+esm'),
    ]);
    const ff = new FFmpeg();
    const base = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/esm';
    await ff.load({
      coreURL: await util.toBlobURL(base + '/ffmpeg-core.js', 'text/javascript'),
      wasmURL: await util.toBlobURL(base + '/ffmpeg-core.wasm', 'application/wasm'),
    });
    // Only cache once fully loaded, so a failed download can be retried.
    _ffmpeg = ff;
    _util = util;
  }
  if (onProgress && !_ffmpegHandlersBound) {
    _ffmpeg.on('progress', ({ progress }) => window.__vt_onProgress && window.__vt_onProgress(progress));
    _ffmpeg.on('log', ({ message }) => { _log.push(message); if (_log.length > 200) _log.shift(); });
    _ffmpegHandlersBound = true;
  }
  return { ffmpeg: _ffmpeg, util: _util };
}

/* ---------- Shared runner ---------- */
async function runConvert({ root, toolId, file, args, outputName, outputExt, mime }) {
  if (_busy) {
    toast('A video is already being processed. Wait for it to finish.', 'error');
    return;
  }
  _busy = true;
  const bar = root.querySelector('#vtBar');
  const pct = root.querySelector('#vtPct');
  const status = root.querySelector('#vtStatus');
  const dl = root.querySelector('#vtDownload');

  bar.style.width = '0%';
  pct.textContent = '0%';
  status.textContent = 'Loading FFmpeg (first run downloads ~30 MB)…';
  dl.classList.add('hidden');
  dl.disabled = true;
  analytics.trackToolStart(toolId);

  window.__vt_onProgress = (p) => {
    const v = Math.max(0, Math.min(99, Math.round(p * 100)));
    bar.style.width = v + '%';
    pct.textContent = v + '%';
  };

  const heartbeat = setInterval(() => {
    if (pct.textContent !== '100%' && pct.textContent !== '0%') {
      status.textContent = 'Encoding… ' + pct.textContent + ' (this can take a while)';
    }
  }, 3000);

  let inputMountDir = null;
  let inputFileName = null;
  let outName = null;
  let ffmpeg = null;

  try {
    ({ ffmpeg } = await loadFFmpeg(true));

    // ---- Mount the file via WORKERFS (no memory copy) ----
    inputMountDir = '/input';
    inputFileName = file.name;
    const inputPath = `${inputMountDir}/${inputFileName}`;

    status.textContent = 'Mounting file…';
    await ffmpeg.createDir(inputMountDir);
    await ffmpeg.mount('WORKERFS', { files: [file] }, inputMountDir);

    status.textContent = 'Encoding (this can take a while)…';

    // Output still goes to MEMFS — but we stream it out in chunks below
    outName = 'output.' + outputExt;
    const fullArgs = args(inputPath, outName);
    _log.length = 0;
    const code = await ffmpeg.exec(fullArgs);
    if (code !== 0) {
      const tail = _log.slice(-6).join('\n');
      if (/does not contain any stream|matches no streams|Output file .* does not contain/i.test(tail)) {
        throw new Error('This video has no audio track to extract.');
      }
      throw new Error('FFmpeg exited with code ' + code + (tail ? ':\n' + tail : ''));
    }

    status.textContent = 'Reading output…';

    // ---- Stream the output in chunks (avoids a second full copy) ----
    const chunks = [];
    const fileStream = await ffmpeg.readFile(outName);
    // readFile returns a Uint8Array; chunk it manually to avoid huge Blob construction
    const CHUNK = 4 * 1024 * 1024;
    for (let i = 0; i < fileStream.length; i += CHUNK) {
      chunks.push(fileStream.subarray(i, Math.min(i + CHUNK, fileStream.length)));
    }
    const blob = new Blob(chunks, { type: mime });

    clearInterval(heartbeat);
    bar.style.width = '100%';
    pct.textContent = '100%';
    status.textContent = 'Done: ' + fmtBytes(blob.size) + ' (was ' + fmtBytes(file.size) + ')';
    dl.classList.remove('hidden');
    dl.disabled = false;
    dl.onclick = () => {
      download(blob, outputName(file.name));
      analytics.trackToolDownload(toolId);
    };

    analytics.trackToolComplete(toolId);
    toast('Ready', 'success');
  } catch (e) {
    clearInterval(heartbeat);
    console.error(e);
    analytics.trackError(toolId, e);
    // A crashed WASM instance can't be reused: drop it so the next run starts fresh.
    if (_ffmpeg) { try { _ffmpeg.terminate(); } catch {} }
    _ffmpeg = null; _ffmpegHandlersBound = false; ffmpeg = null;
    const msg = String((e && e.message) || e);
    status.textContent = 'Failed: ' + msg.split('\n')[0];
    if (msg.toLowerCase().includes('memory') || msg.toLowerCase().includes('abort')) {
      toast('Out of memory. Try a smaller file or close other tabs.', 'error', 8000);
    } else if (!_ffmpeg) {
      toast('Could not download FFmpeg. Check your connection and try again.', 'error', 8000);
    } else {
      toast(msg.split('\n')[0], 'error', 8000);
    }
  } finally {
    clearInterval(heartbeat);
    if (ffmpeg && inputMountDir) {
      try { await ffmpeg.unmount(inputMountDir); } catch {}
      try { await ffmpeg.deleteDir(inputMountDir); } catch {}
    }
    if (ffmpeg && outName) { try { await ffmpeg.deleteFile(outName); } catch {} }
    window.__vt_onProgress = null;
    _busy = false;
  }
}

/* ---------- Base shell ---------- */
function buildShell(root, { note, title, hint, accept, extraHTML }) {
  root.innerHTML = `<div class="panel">
    <div class="format-note">${note || '<b>Browser-based.</b> First run downloads ~30 MB. Runs entirely on your device — expect slow encoding for HD video.'}</div>
    ${extraHTML || ''}
    <div id="vtDrop"></div>
    <div id="vtWorkspace" class="hidden" style="margin-top:20px">
      <div class="status-row"><span class="label" id="vtStatus">Preparing…</span><span class="pct" id="vtPct">0%</span></div>
      <div class="progress"><div id="vtBar"></div></div>
      <div class="actions">
        <button id="vtDownload" class="btn btn-primary hidden" disabled>${icon('download', 16)} Download</button>
      </div>
    </div>
  </div>`;
  const drop = makeDropZone({
    accept, multiple: false, title, hint,
    onFiles: (files) => root._onFile && root._onFile(files[0]),
  });
  root.querySelector('#vtDrop').appendChild(drop);
}

/* ---------- MP4 → WebM ---------- */
function renderMp4ToWebm(root, toolId) {
  buildShell(root, {
    title: 'Drop an MP4 video',
    hint: 'Converted to WebM locally',
    accept: 'video/mp4,video/*',
  });
  root._onFile = (file) => {
    root.querySelector('#vtWorkspace').classList.remove('hidden');
    runConvert({
      root, toolId, file,
      // VP8 + Vorbis: the VP9 and Opus encoders crash in the single-threaded WASM build.
      args: (i, o) => ['-i', i, '-c:v', 'libvpx', '-crf', '10', '-b:v', '1M', '-c:a', 'libvorbis', o],
      outputExt: 'webm',
      mime: 'video/webm',
      outputName: (n) => n.replace(/\.[^.]+$/, '') + '.webm',
    });
  };
}

/* ---------- WebM → MP4 ---------- */
function renderWebmToMp4(root, toolId) {
  buildShell(root, {
    title: 'Drop a WebM video',
    hint: 'Converted to MP4 locally',
    accept: 'video/webm,video/*',
  });
  root._onFile = (file) => {
    root.querySelector('#vtWorkspace').classList.remove('hidden');
    runConvert({
      root, toolId, file,
      args: (i, o) => ['-i', i, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '26', '-c:a', 'aac', '-b:a', '128k', o],
      outputExt: 'mp4',
      mime: 'video/mp4',
      outputName: (n) => n.replace(/\.[^.]+$/, '') + '.mp4',
    });
  };
}

/* ---------- Video compress ---------- */
function renderVideoCompress(root, toolId) {
  buildShell(root, {
    title: 'Drop a video to compress',
    hint: 'Re-encodes with H.264. Output is MP4',
    accept: 'video/*',
    extraHTML: `<div class="field-group">
      <div class="field"><label>Quality</label>
        <select id="vcQ"><option value="23">High quality</option><option value="28" selected>Balanced</option><option value="33">Small file</option></select>
      </div>
    </div>`,
  });
  root._onFile = (file) => {
    root.querySelector('#vtWorkspace').classList.remove('hidden');
    runConvert({
      root, toolId, file,
      args: (i, o) => ['-i', i, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', root.querySelector('#vcQ').value,
        '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', o],
      outputExt: 'mp4',
      mime: 'video/mp4',
      outputName: (n) => n.replace(/\.[^.]+$/, '') + '_compressed.mp4',
    });
  };
}

/* ---------- Video → GIF ---------- */
function renderVideoToGif(root, toolId) {
  buildShell(root, {
    title: 'Drop a video',
    hint: 'Short clips work best — GIFs are large',
    accept: 'video/*',
    extraHTML: `<div class="field-group">
      <div class="field"><label>FPS</label><input type="number" id="vgFps" value="10" min="5" max="30"/></div>
      <div class="field"><label>Width (px)</label><input type="number" id="vgW" value="480" min="120" max="1280"/></div>
    </div>`,
  });
  root._onFile = (file) => {
    root.querySelector('#vtWorkspace').classList.remove('hidden');
    runConvert({
      root, toolId, file,
      args: (i, o) => ['-i', i, '-vf', `fps=${root.querySelector('#vgFps').value},scale=${root.querySelector('#vgW').value}:-1:flags=lanczos`, '-loop', '0', o],
      outputExt: 'gif',
      mime: 'image/gif',
      outputName: (n) => n.replace(/\.[^.]+$/, '') + '.gif',
    });
  };
}

/* ---------- Video → MP3 ---------- */
function renderVideoToMp3(root, toolId) {
  buildShell(root, {
    title: 'Drop a video',
    hint: 'Extracts the audio track as MP3',
    accept: 'video/*',
  });
  root._onFile = (file) => {
    root.querySelector('#vtWorkspace').classList.remove('hidden');
    runConvert({
      root, toolId, file,
      args: (i, o) => ['-i', i, '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', o],
      outputExt: 'mp3',
      mime: 'audio/mpeg',
      outputName: (n) => n.replace(/\.[^.]+$/, '') + '.mp3',
    });
  };
}

/* ---------- Trim ---------- */
function renderVideoTrim(root, toolId) {
  buildShell(root, {
    title: 'Drop a video to trim',
    hint: 'Cut by start/end time',
    accept: 'video/*',
    extraHTML: `<div class="field-group">
      <div class="field"><label>Start (seconds)</label><input type="number" id="vtStart" value="0" min="0" step="0.1"/></div>
      <div class="field"><label>End (seconds)</label><input type="number" id="vtEnd" min="0" step="0.1"/></div>
    </div>`,
  });
  root._onFile = (file) => {
    root.querySelector('#vtWorkspace').classList.remove('hidden');
    runConvert({
      root, toolId, file,
      args: (i, o) => {
        const a = ['-i', i];
        const s = root.querySelector('#vtStart').value;
        const e = root.querySelector('#vtEnd').value;
        if (s) a.push('-ss', s);
        if (e) a.push('-to', e);
        return a.concat(['-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', o]);
      },
      outputExt: 'mp4',
      mime: 'video/mp4',
      outputName: (n) => n.replace(/\.[^.]+$/, '') + '_trimmed.mp4',
    });
  };
}

/* ---------- Resize ---------- */
function renderVideoResize(root, toolId) {
  buildShell(root, {
    title: 'Drop a video to resize',
    hint: 'Scale to a target width',
    accept: 'video/*',
    extraHTML: `<div class="field-group">
      <div class="field"><label>Width (px)</label><input type="number" id="vrW" value="720" min="120" max="3840"/></div>
    </div>`,
  });
  root._onFile = (file) => {
    root.querySelector('#vtWorkspace').classList.remove('hidden');
    runConvert({
      root, toolId, file,
      args: (i, o) => ['-i', i, '-vf', `scale=${root.querySelector('#vrW').value}:-2`, '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', o],
      outputExt: 'mp4',
      mime: 'video/mp4',
      outputName: (n) => n.replace(/\.[^.]+$/, '') + '_resized.mp4',
    });
  };
}

/* ---------- Change FPS ---------- */
function renderChangeFps(root, toolId) {
  buildShell(root, {
    title: 'Drop a video to change frame rate',
    hint: 'Resamples the video to a new FPS',
    accept: 'video/*',
    extraHTML: `<div class="field-group">
      <div class="field"><label>FPS</label><input type="number" id="vfFps" value="24" min="5" max="120"/></div>
    </div>`,
  });
  root._onFile = (file) => {
    root.querySelector('#vtWorkspace').classList.remove('hidden');
    runConvert({
      root, toolId, file,
      args: (i, o) => ['-i', i, '-r', root.querySelector('#vfFps').value, '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', o],
      outputExt: 'mp4',
      mime: 'video/mp4',
      outputName: (n) => n.replace(/\.[^.]+$/, '') + '_fps.mp4',
    });
  };
}

/* ---------- Extract frames (no FFmpeg — pure canvas) ---------- */
function renderExtractFrames(root, toolId) {
  let video = null;
  let frames = [];

  root.innerHTML = `<div class="panel">
    <div class="format-note"><b>Fast:</b> Runs without FFmpeg — pulls frames directly from a video element.</div>
    <div id="efDrop"></div>
    <div id="efWorkspace" class="hidden" style="margin-top:20px">
      <div class="field-group">
        <div class="field"><label>Frames to extract</label><input type="number" id="efCount" value="10" min="1" max="100"/></div>
        <button id="efGo" class="btn btn-primary">Extract frames</button>
        <button id="efZip" class="btn btn-outline hidden" disabled>${icon('archive', 16)} Download ZIP</button>
      </div>
      <div id="efGrid" class="thumb-grid"></div>
    </div>
  </div>`;

  root.querySelector('#efDrop').appendChild(makeDropZone({
    accept: 'video/*', multiple: false,
    title: 'Drop a video',
    hint: 'Frames are evenly sampled across the clip',
    onFiles: async ([f]) => {
      const url = URL.createObjectURL(f);
      video = document.createElement('video');
      video.src = url;
      video.muted = true;
      video.preload = 'auto';
      await new Promise((r) => video.addEventListener('loadedmetadata', r, { once: true }));
      // Recorded WebM files often report Infinity until you seek past the end.
      if (!isFinite(video.duration)) {
        await seekTo(video, 1e9);
        await seekTo(video, 0);
      }
      root.querySelector('#efWorkspace').classList.remove('hidden');
      analytics.trackToolStart(toolId);
    },
  }));

  root.querySelector('#efGo').addEventListener('click', async () => {
    if (!video || !video.duration) return toast('Drop a video first', 'error');
    const n = Math.max(1, Math.min(100, +root.querySelector('#efCount').value));
    const dur = video.duration;
    const grid = root.querySelector('#efGrid');
    grid.innerHTML = '';
    frames = [];

    for (let i = 0; i < n; i++) {
      const t = (dur * i) / n;
      await seekTo(video, t);
      const c = document.createElement('canvas');
      c.width = video.videoWidth;
      c.height = video.videoHeight;
      c.getContext('2d').drawImage(video, 0, 0);
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      frames.push({ name: `frame-${String(i + 1).padStart(3, '0')}.png`, blob });
      const url = URL.createObjectURL(blob);
      const div = document.createElement('div');
      div.className = 'thumb';
      div.innerHTML = `<img src="${url}"/><div class="done">${i + 1}</div>`;
      grid.appendChild(div);
    }
    root.querySelector('#efZip').classList.remove('hidden');
    root.querySelector('#efZip').disabled = false;
    analytics.trackToolComplete(toolId);
    toast(`Extracted ${n} frames`, 'success');
  });

  root.querySelector('#efZip').addEventListener('click', async () => {
    if (!frames.length) return;
    const { default: JSZip } = await import('https://cdn.jsdelivr.net/npm/jszip@3.10.1/+esm');
    const zip = new JSZip();
    frames.forEach((f) => zip.file(f.name, f.blob));
    const blob = await zip.generateAsync({ type: 'blob' });
    download(blob, 'video-frames.zip');
    analytics.trackToolDownload(toolId);
  });
}

function seekTo(video, time) {
  return new Promise((resolve) => {
    const handler = () => {
      video.removeEventListener('seeked', handler);
      resolve();
    };
    video.addEventListener('seeked', handler);
    video.currentTime = time;
  });
}

/* ---------- Export ---------- */
export const VIDEO_TOOLS = {
  'mp4-to-webm':    { name: 'MP4 → WebM',      render: renderMp4ToWebm },
  'webm-to-mp4':    { name: 'WebM → MP4',      render: renderWebmToMp4 },
  'compress':       { name: 'Compress',        render: renderVideoCompress },
  'to-gif':         { name: 'Video → GIF',     render: renderVideoToGif },
  'to-mp3':         { name: 'Video → MP3',     render: renderVideoToMp3 },
  'trim':           { name: 'Trim',            render: renderVideoTrim },
  'resize':         { name: 'Resize',          render: renderVideoResize },
  'change-fps':     { name: 'Change FPS',      render: renderChangeFps },
  'extract-frames': { name: 'Extract Frames',  render: renderExtractFrames },
};
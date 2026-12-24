'use strict';

function setupRecorder() {
  const dialog = $('recorder'), record = $('record'), start = $('startTake');
  const input = $('recordInput'), limit = $('recordLimit'), note = $('recordNote');
  const list = $('takeList'), preview = $('takeAudio'), track = $('takeTrack');
  const takes = [], urls = {};
  let generation = 0, active, preferred = '', unlock = false, serial = 0;

  function stopInput(stream) {
    stream?.getTracks().forEach((t) => t.stop());
  }
  function busy(message) {
    note.textContent = message;
    input.disabled = limit.disabled = start.disabled = true;
  }
  function enable(message) {
    input.disabled = unlock;
    limit.disabled = false;
    start.disabled = !unlock && !input.value;
    start.textContent = unlock ? 'Allow input access' : 'Start recording';
    note.textContent = message || (unlock
      ? 'Allow brief microphone access to list inputs. No audio will be saved.'
      : 'Starts at the playhead. Stops on pause, song end or after 10 minutes.');
  }
  async function findInputs(request = false) {
    const ticket = ++generation, media = navigator.mediaDevices;
    if (!media?.getUserMedia || !media.enumerateDevices || !window.AudioWorkletNode) {
      busy('Open Soundcheck in Chrome from a local file, localhost or HTTPS to record.');
      return;
    }
    busy(request ? 'Waiting for microphone permission…' : 'Checking audio inputs…');
    let probe;
    try {
      if (request) probe = await media.getUserMedia({ audio: true });
      const devices = (await media.enumerateDevices()).filter((d) =>
        d.kind === 'audioinput' && d.deviceId && d.label &&
        !['default', 'communications'].includes(d.deviceId));
      if (ticket !== generation) return;
      input.replaceChildren(new Option('Select an input', ''));
      for (const d of devices) input.add(new Option(d.label, d.deviceId));
      // Never fall back to the computer microphone on a missing USB interface.
      const selected = preferred ? devices.find((d) => d.deviceId === preferred)
        : devices.find((d) => /spark mini/i.test(d.label));
      input.value = selected?.deviceId || '';
      unlock = !devices.length;
      enable(unlock && request ? 'No named inputs found. Connect the amp and try again.' : '');
    } catch {
      if (ticket === generation) {
        unlock = true;
        enable('Allow microphone access in your browser and system settings, then retry.');
      }
    } finally {
      stopInput(probe);
    }
  }
  function listen() {
    const at = preview.currentTime, playing = !preview.paused;
    preview.src = urls[track.value];
    if (at) preview.currentTime = at;
    if (playing) preview.play().catch(() => {});
  }
  function review() {
    const take = takes[list.selectedIndex];
    preview.pause();
    for (const url of Object.values(urls)) URL.revokeObjectURL(url);
    $('takeDownloads').replaceChildren();
    if (!take) {
      preview.removeAttribute('src');
      preview.load();
      $('takeReview').hidden = true;
      return;
    }
    for (const [name, blob] of Object.entries(take.files)) {
      const link = document.createElement('a');
      link.href = urls[name] = URL.createObjectURL(blob);
      link.download = take.name + ' - ' + name + '.wav';
      link.textContent = name;
      $('takeDownloads').append(link);
    }
    $('takeDetails').textContent = take.summary;
    $('takeReview').hidden = false;
    track.value = 'Mix';
    preview.src = urls.Mix;
  }
  function showButton(live, seconds = 0, peak = 0) {
    record.classList.toggle('live', live);
    const text = live ? 'Stop ' + time(seconds) : 'Record';
    if ($('recordLabel').textContent !== text) {
      $('recordLabel').textContent = text;
      record.title = live ? text + ' · Stop recording' : 'Record a take';
      record.setAttribute('aria-label', record.title);
    }
    record.style.setProperty('--level', Math.min(100, Math.sqrt(peak) * 100) + '%');
  }
  function run(player, stream, capture) {
    const { node } = capture, buffer = new TakeBuffer();
    const title = song().title, speed = rate, shift = pitch();
    const seconds = Number(limit.value) || maxTakeSeconds;
    const device = stream.getAudioTracks()[0];
    let ended, stopping = false, reason = '', timeout;
    const done = new Promise((resolve) => { ended = resolve; });
    function stop(message = '') {
      if (!stopping) {
        stopping = true;
        if (message) reason = message;
        node.port.postMessage({ stop: true });
        timeout = setTimeout(() => finish('Capture interrupted. Check the end of this take.'), 1000);
      }
      return done;
    }
    async function finish(message) {
      if (player.recording?.stop !== stop) return;
      clearTimeout(timeout);
      device.onended = device.onmute = null;
      stopInput(stream);
      capture.disconnect();
      player.recording = null;
      ended();
      if (engine === player) pause();
      record.classList.remove('live');
      record.disabled = true;
      $('recordLabel').textContent = 'Saving…';
      record.setAttribute('aria-label', 'Saving take');
      const warnings = [message || reason];
      let files;
      try {
        if (buffer.frames) files = await buffer.files();
      } catch (error) {
        notice(error.message, 7000);
        return;
      } finally {
        record.disabled = false;
        showButton(false);
        active = null;
      }
      if (buffer.frames) {
        if (buffer.inputPeak < 0.0001) warnings.push('No guitar signal. Check the USB input.');
        else if (buffer.inputPeak >= 1) warnings.push('Guitar clipped. Lower the input level.');
        if (!buffer.backingPeak) warnings.push('The backing was silent.');
        else if (buffer.backingPeak > 1) warnings.push('Backing reduced by ' +
          (20 * Math.log10(buffer.backingPeak / 0.98)).toFixed(1) + ' dB to prevent clipping.');
        const length = buffer.frames / takeRate;
        const id = 'Take ' + (++serial);
        const label = id + ' · ' + title + ' · ' + roundedTime(length);
        const name = [title, id, new Date().toISOString().slice(0, 19)]
          .join(' - ').replace(/[\\/:*?"<>|]/g, '-');
        const summary = [Math.round(100 * speed) + '%', (shift > 0 ? '+' : '') + shift + ' st',
          '24-bit · 44.1 kHz', device.label].join(' · ') + ' ' + warnings.filter(Boolean).join(' ');
        list.add(new Option(label, id));
        list.selectedIndex = takes.length;
        takes.push({ name, summary, files });
        review();
      } else {
        warnings.push('No audio captured. Check the connection and try again.');
      }
      if (engine === player && !wantsPlay) {
        dialog.showModal();
        enable(buffer.frames ? '' : warnings.filter(Boolean).join(' '));
      } else notice('Recording stopped. Open Record to review your take.');
    }
    node.port.onmessage = ({ data }) => {
      if (data.done) return finish();
      const peak = buffer.append(data.block, data.count);
      node.port.postMessage({ recycle: data.block }, data.block.map((channel) => channel.buffer));
      showButton(true, buffer.frames / takeRate, peak);
    };
    node.onprocessorerror = () => finish('Audio processing stopped unexpectedly.');
    device.onended = () => stop('Guitar input disconnected.');
    device.onmute = () => { reason = 'Guitar input was interrupted. Check for gaps.'; };
    player.schedule(player.offset);
    node.port.postMessage({
      start: Math.round(player.state.at * takeRate),
      frames: seconds * takeRate,
    });
    active = player.recording = { stop, stream };
    wantsPlay = true;
    dialog.close();
    showButton(true);
    updatePlay();
  }
  async function begin() {
    if (unlock) return findInputs(true);
    if (!input.value || active) return;
    preview.pause();
    preferred = input.value;
    const ticket = ++generation;
    busy('Loading the song and preparing the input…');
    let stream, capture, player;
    try {
      player = await ensureReady();
      if (ticket !== generation) return;
      if (!player) throw Error('Could not load this song. Check the audio folder.');
      await player.ctx.resume();
      if (ticket !== generation) return;
      stream = await navigator.mediaDevices.getUserMedia({ audio: {
        deviceId: { exact: preferred }, channelCount: 1,
        echoCancellation: false, autoGainControl: false, noiseSuppression: false,
      } });
      if (ticket !== generation) return;
      capture = await captureNode(player, stream);
      if (ticket !== generation || engine !== player) return;
      if (stream.getAudioTracks()[0]?.readyState !== 'live') throw Error('Input disconnected.');
      run(player, stream, capture);
    } catch (error) {
      if (ticket === generation) enable(error.name === 'NotAllowedError'
        ? 'Microphone access denied. Check browser and system settings.'
        : 'Could not record. ' + error.message);
    } finally {
      if (active?.stream !== stream || !stream) {
        stopInput(stream);
        capture?.disconnect();
        if (player && !wantsPlay && !exporting && !active) player.ctx.suspend().catch(() => {});
      }
    }
  }
  record.onclick = () => {
    if (active) return pause();
    pause();
    dialog.showModal();
    findInputs();
  };
  dialog.onclose = () => {
    ++generation;
    preview.pause();
  };
  input.onchange = () => { preferred = input.value; enable(); };
  $('discardTake').onclick = () => {
    if (!confirm('Discard ' + list.value + ' from this page? Saved files will stay on disk.')) return;
    takes.splice(list.selectedIndex, 1);
    list.remove(list.selectedIndex);
    list.selectedIndex = takes.length - 1;
    review();
  };
  start.onclick = begin;
  list.onchange = review;
  track.onchange = listen;
  window.addEventListener('pagehide', () => stopInput(active?.stream));
  window.addEventListener('beforeunload', (event) => {
    if (active || takes.length) {
      event.preventDefault();
      event.returnValue = true;
    }
  });
}
setupRecorder();

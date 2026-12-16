/* One reliable, ordered game channel per guest. Signaling carries only the SDP. */
(function (root) {
  'use strict';
  const LABEL = 'vector-arena-v1';
  const HEADER = 8, PAYLOAD = 12000 - HEADER, MAX_MESSAGE = 4 * 1024 * 1024;
  const HIGH_WATER = 256 * 1024, MAX_QUEUED = 2 * MAX_MESSAGE;
  const invalid = 'Invalid game message.';

  function create({ iceServers = [], onOpen, onMessage, onClose } = {}) {
    if (!root.RTCPeerConnection) throw new Error('This browser does not support WebRTC.');
    const peer = new root.RTCPeerConnection({ iceServers });
    const encoder = new TextEncoder(), decoder = new TextDecoder('utf-8', { fatal: true });
    const queue = [];
    let channel, role, closed = false, opened = false, accepted = false;
    let queued = 0, incoming = null, received = 0;
    let disconnectTimer, packetTimer, cancelGather;

    function close(reason = 'Connection closed.') {
      if (closed) return;
      closed = true;
      clearTimeout(disconnectTimer); clearTimeout(packetTimer);
      cancelGather?.();
      queue.length = 0; incoming = null;
      channel?.close(); peer.close();
      onClose?.(reason);
    }
    function checkConnection() {
      if (closed) return;
      const states = [peer.connectionState, peer.iceConnectionState];
      if (states.includes('failed') || states.includes('closed')) return close('The peer connection failed.');
      if (states.includes('disconnected')) {
        disconnectTimer ??= setTimeout(() => close('The peer disconnected.'), 5000);
      } else {
        clearTimeout(disconnectTimer); disconnectTimer = null;
      }
    }
    peer.onconnectionstatechange = peer.oniceconnectionstatechange = checkConnection;

    // The two unsigned integers identify the byte length and offset. Ordered
    // delivery lets each direction assemble a single message at a time.
    function receive({ data }) {
      if (closed) return;
      if (!(data instanceof ArrayBuffer) || data.byteLength <= HEADER || data.byteLength > HEADER + PAYLOAD) return close(invalid);
      const frame = new DataView(data), total = frame.getUint32(0), offset = frame.getUint32(4);
      const size = data.byteLength - HEADER;
      if (!total || total > MAX_MESSAGE || offset !== received || size !== Math.min(total - offset, PAYLOAD) ||
          (incoming && incoming.length !== total)) return close(invalid);
      if (!incoming) {
        incoming = new Uint8Array(total);
        packetTimer = setTimeout(() => close('Game message timed out.'), 20000);
      }
      incoming.set(new Uint8Array(data, HEADER), offset);
      received += size;
      if (received < total) return;
      clearTimeout(packetTimer);
      let value;
      try { value = JSON.parse(decoder.decode(incoming)); }
      catch (_) { return close(invalid); }
      incoming = null; received = 0;
      onMessage?.(value);
    }
    function drain() {
      while (!closed && queue.length && channel.bufferedAmount < HIGH_WATER) {
        const { bytes, offset } = queue[0];
        const size = Math.min(PAYLOAD, bytes.length - offset);
        const frame = new ArrayBuffer(HEADER + size), header = new DataView(frame);
        header.setUint32(0, bytes.length); header.setUint32(4, offset);
        new Uint8Array(frame, HEADER).set(bytes.subarray(offset, offset + size));
        queue[0].offset += size;
        if (queue[0].offset === bytes.length) { queue.shift(); queued -= bytes.length; }
        try { channel.send(frame); }
        catch (_) { close('Could not send the game update.'); }
      }
    }
    function send(value) {
      if (closed || !opened || channel.readyState !== 'open') throw new Error('The peer is not connected.');
      const json = JSON.stringify(value);
      if (!json || json.length > MAX_MESSAGE) throw new Error('Invalid or oversized game message.');
      const bytes = encoder.encode(json);
      if (bytes.length > MAX_MESSAGE) throw new Error('Game message is too large.');
      if (queue.length >= 1024 || queued + bytes.length + channel.bufferedAmount > MAX_QUEUED)
        throw new Error('Too many game updates waiting for this peer.');
      queue.push({ bytes, offset: 0 }); queued += bytes.length;
      drain();
      if (closed) throw new Error('The peer disconnected during send.');
    }
    function bind(dc) {
      if (closed || channel || dc.label !== LABEL || !dc.ordered || dc.maxRetransmits != null || dc.maxPacketLifeTime != null) {
        dc.close(); return;
      }
      channel = dc;
      channel.binaryType = 'arraybuffer';
      channel.bufferedAmountLowThreshold = HIGH_WATER / 2;
      channel.onbufferedamountlow = drain;
      channel.onmessage = receive;
      channel.onclose = () => close('The peer disconnected.');
      channel.onerror = () => close('The game channel failed.');
      channel.onopen = () => {
        if (opened || closed) return;
        opened = true;
        onOpen?.();
      };
      if (channel.readyState === 'open') channel.onopen();
    }
    peer.ondatachannel = ({ channel: dc }) => role === 'host' ? bind(dc) : dc.close();

    // Snapshot the local SDP after gathering. Keep LAN candidates usable when
    // an unreachable STUN service delays the browser's completion event.
    function gather() {
      return new Promise((resolve, reject) => {
        let partialTimer;
        const deadline = setTimeout(finish, 7000);
        function finish() {
          clearTimeout(deadline); clearTimeout(partialTimer);
          peer.onicecandidate = peer.onicegatheringstatechange = cancelGather = null;
          const sdp = peer.localDescription?.sdp || '';
          if (closed) reject(new Error('Connection closed.'));
          else if (!sdp.includes('a=candidate:')) reject(new Error('No network route found. Check Wi-Fi or use LAN.'));
          else resolve(sdp);
        }
        function check() {
          if (peer.iceGatheringState === 'complete') finish();
          else if (peer.localDescription?.sdp.includes('a=candidate:')) partialTimer ??= setTimeout(finish, 2000);
        }
        cancelGather = finish;
        peer.onicecandidate = event => event.candidate === null ? finish() : check();
        peer.onicegatheringstatechange = check;
        check();
      });
    }
    function active() {
      if (closed) throw new Error('Connection closed.');
    }
    async function remote(type, sdp) {
      if (typeof sdp !== 'string' || sdp.length > 65536 || !/^m=application /m.test(sdp) || /^m=(?!application )/m.test(sdp))
        throw new Error('Expected a data-only game connection.');
      await peer.setRemoteDescription({ type, sdp });
      active();
    }
    async function negotiate(side, sdp) {
      active();
      if (role) throw new Error('The peer connection has already started.');
      role = side;
      try {
        if (role === 'guest') bind(peer.createDataChannel(LABEL, { ordered: true }));
        else await remote('offer', sdp);
        const description = role === 'guest' ? await peer.createOffer() : await peer.createAnswer();
        active();
        await peer.setLocalDescription(description);
        active();
        return await gather();
      } catch (error) { close('Could not establish the game connection.'); throw error; }
    }
    async function accept(sdp) {
      active();
      if (role !== 'guest' || accepted) throw new Error('No pending game offer.');
      accepted = true;
      try { await remote('answer', sdp); }
      catch (error) { close('Could not accept the host response.'); throw error; }
    }
    return { offer: () => negotiate('guest'), answer: sdp => negotiate('host', sdp), accept, send, close };
  }
  if (typeof module === 'object' && module.exports) module.exports = { create };
  else root.ArenaRTCLink = Object.freeze({ create });
})(globalThis);

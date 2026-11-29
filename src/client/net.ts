import type { ClientMsg, ServerMsg } from '../shared/protocol';
import type { Slot } from '../shared/run';

// WebSocket mit automatischem Wiederverbinden
export class Connection {
  ws?: WebSocket;
  closed = false;
  constructor(private join: Extract<ClientMsg, { t: 'join' }>, private onMsg: (m: ServerMsg) => void, private onStatus: (online: boolean) => void) {
    this.open();
  }
  private open() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => { this.onStatus(true); ws.send(JSON.stringify(this.join)); };
    ws.onmessage = (e) => this.onMsg(JSON.parse(e.data));
    ws.onclose = () => { this.onStatus(false); if (!this.closed) setTimeout(() => this.open(), 1500); };
  }
  send(m: ClientMsg) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }
  close() { this.closed = true; this.ws?.close(); }
}

// WebRTC-Verbindung zum Partner ("Perfect Negotiation"), überträgt den Emulator-Bildschirm.
export class PeerLink {
  pc!: RTCPeerConnection;
  private makingOffer = false;
  private ignoreOffer = false;
  private local?: MediaStream;
  constructor(private mySlot: Slot, private sendSignal: (data: unknown) => void, private onRemote: (s: MediaStream | null) => void, private iceServers?: RTCIceServer[]) {
    this.reset();
  }
  get polite() { return this.mySlot === 'B'; }
  reset() {
    this.pc?.close();
    this.onRemote(null);
    const pc = new RTCPeerConnection({ iceServers: this.iceServers ?? [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }] });
    this.pc = pc;
    pc.ontrack = (e) => this.onRemote(e.streams[0] ?? new MediaStream([e.track]));
    pc.onicecandidate = (e) => e.candidate && this.sendSignal({ candidate: e.candidate });
    pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') pc.restartIce(); };
    pc.onnegotiationneeded = async () => {
      try {
        this.makingOffer = true;
        await pc.setLocalDescription();
        this.sendSignal({ description: pc.localDescription });
      } finally { this.makingOffer = false; }
    };
    if (this.local) for (const t of this.local.getTracks()) pc.addTrack(t, this.local);
  }
  setLocalStream(s: MediaStream) {
    this.local = s;
    const senders = this.pc.getSenders();
    for (const t of s.getTracks()) {
      const existing = senders.find((x) => x.track?.kind === t.kind);
      if (existing) existing.replaceTrack(t); else this.pc.addTrack(t, s);
    }
  }
  async handle(data: { description?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit }) {
    const pc = this.pc;
    try {
      if (data.description) {
        const collision = data.description.type === 'offer' && (this.makingOffer || pc.signalingState !== 'stable');
        this.ignoreOffer = !this.polite && collision;
        if (this.ignoreOffer) return;
        await pc.setRemoteDescription(data.description);
        if (data.description.type === 'offer') {
          await pc.setLocalDescription();
          this.sendSignal({ description: pc.localDescription });
        }
      } else if (data.candidate) {
        try { await pc.addIceCandidate(data.candidate); } catch (e) { if (!this.ignoreOffer) throw e; }
      }
    } catch (e) { console.warn('WebRTC', e); }
  }
  close() { this.pc.close(); }
}

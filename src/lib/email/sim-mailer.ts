// In-memory mailer for tests and SIMULATION_MODE (ARCHITECTURE 14.6). Sends nothing outside the process.
import type { Envelope, Mailer, OutgoingEmail } from "./types";

export class SimMailer implements Mailer {
  inbox: { envelope: Envelope; text: string }[] = [];
  sent: OutgoingEmail[] = [];
  failNextSends = 0; // test hook: the next N sends throw
  private n = 0;

  async send(msg: OutgoingEmail): Promise<{ messageId: string }> {
    if (this.failNextSends > 0) { this.failNextSends--; throw new Error("sim send failure"); }
    this.sent.push(msg);
    return { messageId: `<sim-${++this.n}@sim.local>` };
  }
  async listNewEnvelopes(afterUid: number, notBefore: Date, max: number): Promise<Envelope[]> {
    return this.inbox.map((m) => m.envelope).filter((e) => e.uid > afterUid && e.receivedAt >= notBefore).sort((a, b) => a.uid - b.uid).slice(0, max);
  }
  async fetchNewText(uid: number): Promise<string> {
    return this.inbox.find((m) => m.envelope.uid === uid)?.text ?? "";
  }
}

/**
 * True for an address only a Tailscale network reaches: 100.64.0.0/10, or a `*.ts.net` name.
 * Tailscale encrypts what passes over it, so a plain http link on such an address stays private.
 */
export function isTailscaleHost(host: string): boolean {
  const ipv4 = /^100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (ipv4 !== null) {
    const second = Number(ipv4[1]);
    return second >= 64 && second <= 127;
  }
  return host.toLowerCase().endsWith(".ts.net");
}

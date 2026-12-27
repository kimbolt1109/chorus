/**
 * True for an address in the range Tailscale gives out, 100.64.0.0/10, or a `*.ts.net` name.
 * Mobile carriers and some Wi-Fi networks use the same range, so never promise on this alone that
 * a link is encrypted.
 */
export function looksLikeTailscaleHost(host: string): boolean {
  const ipv4 = /^100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (ipv4 !== null) {
    const second = Number(ipv4[1]);
    return second >= 64 && second <= 127;
  }
  return host.toLowerCase().endsWith(".ts.net");
}

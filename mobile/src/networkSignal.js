// NetInfo reports Wi-Fi strength as a percentage on Android. Keep Wi-Fi as the
// source even on devices that cannot read its strength.
export function networkSignal(network) {
  if (network?.isConnected === false) return { signal: 'none' };
  const strength = network?.details?.strength;
  const validStrength = Number.isFinite(strength) && strength >= 0 && strength <= 100;
  if (network?.type === 'wifi' && network.isConnected) {
    return { wifi: { strength: validStrength ? strength : null } };
  }
  if (!validStrength) return {};
  return { signal: strength < 30 ? 'weak' : strength < 65 ? 'fair' : 'good' };
}

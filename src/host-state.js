// DSH keeps legacy filenames. Other host IDs are explicit, stable and path-safe.
export function hostStateFile(hostId, name) {
  if (typeof hostId !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(hostId)) {
    throw new TypeError('Invalid agent host ID');
  }
  return hostId === 'dsh' ? name : 'host-' + hostId + '.' + name;
}

export function isValidHost(host: string): boolean {
  if (host.length < 1 || host.length > 253) return false
  return /^(?=.{1,253}$)[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$/.test(host)
}

export function isValidCredentialRef(ref: string): boolean {
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(ref)) return false
  return ref !== '.' && ref !== '..' && !ref.includes('..')
}

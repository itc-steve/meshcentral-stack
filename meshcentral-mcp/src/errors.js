// Only local, fixed messages may cross the MCP boundary. Exceptions can contain credentials or remote data.
const messages = new Map([
  ['Missing login token', 'TOKEN_MISSING: Install the account’s private token file.'],
  ['Invalid login token', 'TOKEN_INVALID: Check the token fields, server origin, owner and mode (0600); restart Pi/MCP.'],
  ['Expired login token', 'TOKEN_EXPIRED: Replace the expiring token and restart Pi/MCP.'],
  ['Expected a one-day token', 'TOKEN_INVALID: Use a permanent cleanup token or one valid for at most one day.'],
  ['Login failed', 'AUTH: Login rejected. Check the account, token and login policy.'],
  ['Disconnected', 'DISCONNECTED: MeshCentral closed the connection. Check service health and session validity.'],
  ['Reader session failed', 'AUTH: No authenticated reader session. Check the reader token and WebSocket access.'],
  ['Reader scope changed', 'SCOPE: Reader identity or rights changed. Verify the reader account.'],
  ['Operator scope changed', 'SCOPE: Verify operator identity, permissions and exact device or group links.'],
  ['Cleanup scope changed', 'SCOPE: Verify the cleanup account and approved group removal rights.'],
  ['Invalid target', 'TARGET: Check the configured device and group IDs.'],
  ['Unexpected device', 'TARGET: Device inventory differs from the pinned IDs, groups or labels.'],
  ['Unexpected group', 'SCOPE: Inventory contains an unexpected group.'],
  ['Group no longer visible', 'SCOPE: Cannot verify access to the pinned group.'],
  ['Review changed', 'STALE_REVIEW: Device changed, reconnected or disappeared. Refresh the offline list.'],
  ['Unsupported Windows agent', 'TARGET: A supported Windows MeshAgent service is required. Check device status.'],
  ['Offline', 'OFFLINE: Wait for the MeshAgent to reconnect.'],
  ['Partial inventory', 'INCOMPLETE: MeshCentral returned a filtered or paged inventory.'],
  ['Duplicate device', 'INCOMPLETE: Duplicate node IDs in inventory.'],
  ['Result too long', 'TOO_LARGE: Narrow the request or use a smaller inventory limit.'],
  ['Command unavailable', 'COMMAND: No verified command output. Check agent support and user rights.'],
  ['Write not confirmed', 'CLIPBOARD: Windows did not confirm the clipboard update.'],
  ['Already exists', 'EXISTS: Choose a new destination filename.'],
  ['Invalid transfer directory or name', 'STAGING: Check the staging directory owner, mode (0700) and filename.'],
  ['Invalid upload', 'UPLOAD: Check staged file ownership, type and the 16 MiB limit.'],
  ['Invalid download', 'DOWNLOAD: Invalid transfer data or file exceeds 16 MiB.'],
  ['No session', 'RELAY: MeshCentral did not issue desktop or file relay credentials.'],
  ['Frame restart', 'SCREEN_RESIZED: Display changed after the first tile. Partial image discarded.'],
  ['Invalid KVM size', 'SCREEN_PROTOCOL: Invalid desktop packet length.'],
  ['Missing screen size', 'SCREEN_PROTOCOL: Desktop tile arrived before display dimensions.'],
  ['Tile outside frame', 'SCREEN_PROTOCOL: Desktop tile starts outside the display.'],
  ['Invalid screen size', 'SCREEN_SIZE: Display dimensions are empty or exceed 12 million pixels.'],
  ['Screen too large', 'TOO_LARGE: Reduce the guest screen resolution.'],
  ['Frame too large', 'TOO_LARGE: Desktop frame exceeds the transport limit.'],
  ['Unsupported tile image', 'SCREENSHOT: Unsupported desktop tile. Check the MeshAgent version.'],
  ['Directory unavailable', 'DIRECTORY: Check the guest path and service account permissions.'],
  ['Download unavailable', 'DOWNLOAD: Check the file and the 16 MiB limit.'],
  ['Upload interrupted', 'UPLOAD: The transfer was interrupted. Check the destination for a partial file.'],
  ['Relay refused', 'RELAY: Check agent connectivity and remote access rights.'],
]);

export function diagnosis(error) {
  if (error?.name === 'TimeoutError' || error?.cause?.name === 'TimeoutError' || error?.code === 'ETIMEDOUT') {
    return 'TIMEOUT: No response before the deadline. Check MeshCentral and the agent.';
  }
  if (error?.name === 'AbortError') return 'CANCELLED: The request was interrupted.';
  if (['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH'].includes(error?.code)) return 'UNREACHABLE: Check the MeshCentral service and network.';
  if (error?.code === 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH') return 'TOO_LARGE: MeshCentral WebSocket message exceeded the receive limit.';
  if (error?.code === 'EEXIST') return messages.get('Already exists');
  if (error?.code === 'ENOENT') return 'MISSING_FILE: Check the local CA and any staged transfer file.';
  if (/CERT|TLS|SELF_SIGNED|UNABLE_TO_VERIFY/.test(error?.code)) return 'TLS: Verify the server certificate and trusted CA. For remote MCP also check client certificate expiry and trust.';
  return messages.get(error?.message) ?? 'UNVERIFIED: Check the connection, permissions and server response format.';
}

export function failure(role, error, uncertain = false) {
  const warning = uncertain ? ' The action may have run. Check actual state before retrying.' : '';
  return { isError: true, content: [{ type: 'text', text: `${role} — ${diagnosis(error)}${warning}` }] };
}

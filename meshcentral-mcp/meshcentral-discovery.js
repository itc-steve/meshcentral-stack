// Pi's tool_search skips already active tools, including the direct MCP reader.
const inventory = [
  'mcp__meshcentral__mesh_list_devices',
  'mcp__meshcentral__mesh_list_groups',
  'mcp__meshcentral__mesh_server_info',
];

const operator = ['mesh_device_status', 'mesh_run_command', 'mesh_screenshot', 'mesh_get_clipboard', 'mesh_set_clipboard', 'mesh_file_list', 'mesh_file_read'];

export default function meshcentralDiscovery(pi) {
  pi.on('tool_result', event => {
    if (event.toolName !== 'tool_search' || event.isError || event.parentToolCallId) return;
    const query = event.input?.query;
    if (typeof query !== 'string') return;
    const search = query.trim().toLowerCase();
    if (!/mesh[ _-]?central|mesh_(?:list_devices|list_groups|server_info|delete_devices)|^mesh$/.test(search) && !operator.includes(search)) return;
    const active = pi.getActiveTools();
    const readers = inventory.filter(name => active.includes(name));
    if (!readers.length) return;
    let text = `MeshCentral inventory already active in Pi: ${readers.join(', ')}. Use these tools with trusted local handling, never shell or raw stdio.`;
    const controls = operator.filter(name => active.includes(name) && (!['mesh_run_command', 'mesh_screenshot'].includes(name) || active.includes('ask_user')));
    if (controls.length) {
      text += ` Separate top-level operator tools (no MCP prefix): ${controls.join(', ')}. Use one authorized nodeid, plus meshid and label from the same inventory row when required. Commands and screenshots require ask_user alone next.`;
    }
    if (active.includes('mesh_delete_devices') && active.includes('ask_user')) {
      text += ' For reviewed offline removal only, use the separate top-level mesh_delete_devices (no MCP prefix), then ask_user alone for approval.';
    }
    const empty = event.content.length === 1 && event.content[0].text === 'No matching tools found.';
    const hint = { type: 'text', text: empty ? text : text + '\n' };
    return { content: empty ? [hint] : [hint, ...event.content], structuredContent: event.structuredContent };
  });
}

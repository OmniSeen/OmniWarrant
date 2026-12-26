/** What Settings > Tools shows of the extensions OmniWarrant can use (vulnerability lookups, web search, MCP servers). */
export interface ToolsView {
  /** An optional NVD API key is saved. */
  nvdKey: boolean;
}
export interface ToolsResponse { tools: ToolsView }

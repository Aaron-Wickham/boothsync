"""Connect an AI: the user's own AI app (Claude, ChatGPT, Cursor, Gemini) works BoothSync for them.

Off until the user turns it on in Settings. `settings` holds the switch and the key, `launcher` the small program an
AI app starts, `server` speaks MCP (the Model Context Protocol) at /mcp, `tools*` are what the AI can do, and `steps`
takes its changes back.
"""

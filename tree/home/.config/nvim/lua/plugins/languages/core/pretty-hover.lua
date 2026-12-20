-- hover功能
-- <ctrl>k 开启hover
return {
  "Fildo7525/pretty_hover",
  event = "LspAttach",
  ---@type PrettyHoverConfig
  opts = {},
  keys = {
    {
      "<C-k>",
      function()
        require("pretty_hover").get_config().hover_cnf = {}
        vim.lsp.buf_request_all(0, "textDocument/hover", function(client)
          return vim.lsp.util.make_position_params(0, client.offset_encoding)
        end, require("pretty_hover.local_request").local_hover_request)
      end,
      desc = "lsp hover",
    },
  },
}

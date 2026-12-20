(_
  (tag_name) @_tag
  (attribute
    (attribute_name) @_attr
    [
      (quoted_attribute_value (attribute_value) @path)
      (attribute_value) @path
    ])
  (#lua-match? @_tag "^[iI][mM][gG]$")
  (#lua-match? @_attr "^[sS][rR][cC]$")) @image

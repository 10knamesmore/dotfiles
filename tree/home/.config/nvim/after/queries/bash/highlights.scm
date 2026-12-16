; extends

((command argument: (_) @property)
 (#shell-part? @property "option")
 (#shell-range! @property "option"))

((command argument: (_) @operator)
 (#shell-part? @operator "operator")
 (#shell-range! @operator "operator"))

((command argument: (_) @number)
 (#shell-part? @number "value")
 (#shell-range! @number "value"))

((command argument: (_) @string.special.path)
 (#shell-part? @string.special.path "path")
 (#shell-range! @string.special.path "path"))

((command argument: (_) @keyword.conditional)
 (#shell-part? @keyword.conditional "special")
 (#shell-range! @keyword.conditional "special"))

((command argument: (_) @function.call)
 (#shell-part? @function.call "call"))

((command argument: (_) @module)
 (#shell-part? @module "module"))

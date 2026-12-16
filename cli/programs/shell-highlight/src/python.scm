; Refine the grammar's highlights with the groups used in Neovim.
["(" ")" "[" "]" "{" "}"] @punctuation.bracket
["," "." ";" ":" (ellipsis)] @punctuation.delimiter
(interpolation "{" @punctuation.special "}" @punctuation.special) @none
(format_expression "{" @punctuation.special "}" @punctuation.special)
(line_continuation) @punctuation.special
(type_conversion) @function.macro
[(escape_sequence) (escape_interpolation)] @string.escape
(expression_statement (string) @string.documentation)
[(true) (false)] @boolean
"@" @operator
"del" @keyword.operator
["def" "lambda"] @keyword.function
["if" "elif" "else" "match" "case"] @keyword.conditional
["for" "while" "break" "continue"] @keyword.repeat
["try" "except" "raise" "finally"] @keyword.exception
["type" "class"] @keyword.type
["return" "yield"] @keyword.return
"import" @keyword.import
(import_from_statement "from" @keyword.import)
(aliased_import "as" @keyword.import)
(import_statement name: (dotted_name (identifier) @module))
(import_statement name: (aliased_import name: (dotted_name (identifier) @module) alias: (identifier) @module))
(import_from_statement module_name: (dotted_name (identifier) @module))
(import_from_statement module_name: (relative_import (dotted_name (identifier) @module)))

((identifier) @type (#match? @type "^[A-Z].*[a-z]"))
((identifier) @constant (#match? @constant "^[A-Z][A-Z_0-9]*$"))
((identifier) @constant.builtin (#match? @constant.builtin "^__[A-Za-z_0-9]*__$"))
([(type (identifier) @type.builtin) (generic_type (identifier) @type.builtin)]
 (#any-of? @type.builtin "bool" "int" "float" "complex" "list" "tuple" "range" "str"
   "bytes" "bytearray" "memoryview" "set" "frozenset" "dict" "type" "object"))
(class_definition name: (identifier) @type)
((class_definition body: (block (function_definition name: (identifier) @constructor)))
 (#any-of? @constructor "__new__" "__init__"))
(parameters (identifier) @variable.parameter)
(lambda_parameters (identifier) @variable.parameter)
(keyword_argument name: (identifier) @variable.parameter)
(default_parameter name: (identifier) @variable.parameter)
(typed_default_parameter name: (identifier) @variable.parameter)
(typed_parameter (identifier) @variable.parameter)
(parameters [(list_splat_pattern (identifier) @variable.parameter)
             (dictionary_splat_pattern (identifier) @variable.parameter)])
((identifier) @variable.builtin (#any-of? @variable.builtin "self" "cls"))
(attribute attribute: (identifier) @variable.member)
(call function: (attribute attribute: (identifier) @function.method.call))
((call function: (identifier) @constructor) (#match? @constructor "^[A-Z]"))
((call function: (attribute attribute: (identifier) @constructor)) (#match? @constructor "^[A-Z]"))
(decorator "@" @attribute)
(decorator (identifier) @attribute)
(decorator (call function: (identifier) @attribute))
((decorator (identifier) @attribute.builtin)
 (#any-of? @attribute.builtin "classmethod" "property" "staticmethod"))

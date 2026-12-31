eval "$(starship init zsh)"
ZLE_RPROMPT_INDENT=0

# OSC 133：缩放时让 Rex 清除正在编辑的提示符，交给 ZLE 按新宽度重绘。
# 从命令开始执行到退出，终端应保留并重排输出。
if [[ -n $REX_BLOCK && $TERM == xterm-256color ]]; then
    PROMPT=$'%{\e]133;A;redraw=1\a%}'$PROMPT$'%{\e]133;B\a%}'
    _dots_rex_preexec() { print -rn -- $'\e]133;C\a'; }
    _dots_rex_precmd() {
        ((${+STARSHIP_DURATION})) || return 0
        print -rn -- $'\e]133;D;'"$STARSHIP_CMD_STATUS"$'\a'
    }
    add-zsh-hook preexec _dots_rex_preexec
    add-zsh-hook precmd _dots_rex_precmd
fi

# 在 Starship 记录耗时（毫秒）后只输出一次，避免窗口缩放时跟着多行提示符重绘。
_dots_print_result() {
    ((${+STARSHIP_DURATION})) || return 0

    local elapsed result
    if ((STARSHIP_DURATION < 1000)); then
        elapsed="${STARSHIP_DURATION}ms"
    else
        printf -v elapsed '%.1fs' "$((STARSHIP_DURATION / 1000.0))"
    fi
    if ((STARSHIP_CMD_STATUS)); then
        result="%F{#f38ba8}✗ $STARSHIP_CMD_STATUS ·"
    else
        result="%F{#a6e3a1}✓"
    fi
    # Kitty 的 precmd 最后执行。先结束命令并标记提示符，避免结果混入 @last_cmd_output。
    if ((${precmd_functions[(Ie)_ksi_precmd]})); then
        print -rn -- $'\e]133;D;'"$STARSHIP_CMD_STATUS"$'\a\e]133;A\a'
    fi
    print -P -- "%F{#7f849c}╰─ $result $elapsed%f"
}
add-zsh-hook precmd _dots_print_result

zle-line-init() {
    emulate -L zsh
    [[ $CONTEXT == start ]] || return 0

    while true; do
        zle .recursive-edit
        local -i ret=$?
        [[ $ret == 0 && $KEYS == $'\4' ]] || break
        [[ -o ignore_eof ]] || exit 0
    done

    # 提交前把路径移到命令左侧，缩放终端时历史行可以自然折行。
    local -x TZ=Asia/Shanghai
    local PROMPT=$'\n%F{#7f849c}[%*]%f %F{#b4befe}%~%f %F{#a6e3a1}>%f '
    local RPROMPT=''
    zle .reset-prompt

    if ((ret)); then
        zle .send-break
    else
        zle .accept-line
    fi
    return ret
}
zle -N zle-line-init

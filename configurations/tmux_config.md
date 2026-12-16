---
created: 2025-11-05
tool: tmux
tags: [terminal]
---
# TMUX

## Configuration

### Options

Enable mouse usage
``` tangle:~/.config/tmux/tmux.conf
set -g mouse on
```

Zero-out escape time delay
``` tangle:~/.config/tmux/tmux.conf
set -g escape-time 0
```

Increase history size (from 2,000)
``` tangle:~/.config/tmux/tmux.conf
set -g history-limit 1000000
```

Use system clipboard
``` tangle:~/.config/tmux/tmux.conf
set -g set-clipboard on
```

Change the default $TERM to tmux-256color
``` tangle:~/.config/tmux/tmux.conf
set -g default-terminal "tmux-256color"
set -as terminal-overrides ',xterm-256color:Tc'
set -g default-terminal "${TERM}"
```

No bells, but show activity in other windows
``` tangle:~/.config/tmux/tmux.conf
set -g bell-action none
setw -g monitor-activity on
set -g monitor-bell on
set -g visual-bell on
```

Attach to next session if one session is closed
``` tangle:~/.config/tmux/tmux.conf
set -g detach-on-destroy off
```

Use `vi` mode
``` tangle:~/.config/tmux/tmux.conf
set -g mode-keys vi
set -g status-keys vi
```

### Status line

Move status line to top
``` tangle:~/.config/tmux/tmux.conf
set -g status-position top
```

Style status line
``` tangle:~/.config/tmux/tmux.conf
set -g status on
set -g status-style "bg=#2E3434,fg=#6B7A78"
```

Window titles
``` tangle:~/.config/tmux/tmux.conf
setw -g window-status-style "fg=#8FA7A3,bg=#2E3434"
setw -g window-status-format "#{?window_bell_flag, [!],#{?window_activity_flag, [#],}} #I:#W "
setw -g window-status-activity-style "fg=#8FA7A3,bg=#2E3434"
setw -g window-status-bell-style "fg=#2E3434,bg=#CD8980"
setw -g window-status-current-style "fg=#2E3434,bg=#E3A36F"
setw -g window-status-current-format "#{?window_zoomed_flag, [#{window_panes}],} #I:#W "
```

Add git branch to left status (default length: 10)
``` tangle:~/.config/tmux/tmux.conf
set -g status-left "#[fg=#7EC1AE][#S] #(cd #{pane_current_path}; git rev-parse --abbrev-ref HEAD)#[default]"
set -g status-left-length 80
```

Align windows to center
``` tangle:~/.config/tmux/tmux.conf
set -g status-justify centre
```

Start window index on 1
``` tangle:~/.config/tmux/tmux.conf
set -g base-index 1
```

Re-number all windows when any window is closed
``` tangle:~/.config/tmux/tmux.conf
set -g renumber-windows on
```

Change default pane info and format time for right status
``` tangle:~/.config/tmux/tmux.conf
set -g status-right "#[fg=#8FC7B7][#{=21:pane_index}:#{=21:pane_current_command}] #[fg=#AFC3BE]%Y-%m-%d %H:%M "
```

Adjust right status length (default 40)
``` tangle:~/.config/tmux/tmux.conf
set -g status-right-length 40
```

Styling for command prompt
``` tangle:~/.config/tmux/tmux.conf
set -g message-style "bg=#3A4141,fg=#DCE8E5"
set -g message-command-style "bg=#3A4141,fg=#FFD7A0"
setw -g mode-style "fg=#E3A36F,bg=#3F4A4A"
```

Styling panes
``` tangle:~/.config/tmux/tmux.conf
set -g pane-border-style "fg=#3A4141"
set -g pane-active-border-style "fg=#7EC1AE"
```

Style copy mode
``` tangle:~/.config/tmux/tmux.conf
setw -g mode-style "fg=#2E3434,bg=#C97A3D"
```

Set update interval (default: 15 sec)
``` tangle:~/.config/tmux/tmux.conf
set-option -g status-interval 10
```

### Key tables

#### Change defaults

Keep current path when creating new windows/panes
``` tangle:~/.config/tmux/tmux.conf
bind-key -T prefix -N "Split window vertically" '"' split-window -v -c '#{pane_current_path}'
bind-key -T prefix -N "Split window horizontally" '%' split-window -h -c '#{pane_current_path}'
bind-key -T prefix -N "Create new window" c new-window -c '#{pane_current_path}'
```

Remove confirmation before killing window (default: `confirm-before -p "kill-window #W? (y/n)" kill-window`).
``` tangle:~/.config/tmux/tmux.conf
#bind-key -T prefix -N "Kill the current window" & kill-window
```

Remove confirmation before killing pane (default: `confirm-before -p "kill-pane #P? (y/n)" kill-pane`).
``` tangle:~/.config/tmux/tmux.conf
#bind-key -T prefix -N "Kill the current pane" x kill-pane
```

Show keybindings in popup (default: `list-keys -N`).
``` tangle:~/.config/tmux/tmux.conf
bind-key -T prefix -N "List all key bindings" ? display-popup -T "[ Key Bindings ]" -S "fg=#E3A36F" -E "(echo 'My keys'; tmux list-keys -N -T my-keys -P 'C-a '; printf '\nCheatsheets\n'; tmux list-keys -N -T cheatsheets -P 'C-a c '; printf '\nLayouts\n'; tmux list-keys -N -T my-layouts -P 'C-a l '; printf '\nBuilt in\n'; tmux list-keys -N) | less"
```

Vim-like pane switching. The only default this changes is for selecting previously current window (`C-b l`).
``` tangle:~/.config/tmux/tmux.conf
bind-key -T prefix -r -N "Select the previously current window" ^ last-window
bind-key -T prefix -r -N "Select the pane above the active pane" k select-pane -U
bind-key -T prefix -r -N "Select the pane below the active pane" j select-pane -D
bind-key -T prefix -r -N "Select the pane to the right of the active pane" h select-pane -L
bind-key -T prefix -r -N "Select the pane to the left of the active pane" l select-pane -R
```

#### My bindings

Prefixed with `C-a`
``` tangle:~/.config/tmux/tmux.conf
bind-key -T root C-a switch-client -T my-keys
bind-key -T my-keys -N "Reload config" r source-file ~/.config/tmux/tmux.conf \; display-message "~/.config/tmux/tmux.conf reloaded"
bind-key -T my-keys -N "Edit config" e send-keys "nvim ~/.config/tmux/tmux.conf" Enter
bind-key -T my-keys -N "Jump to last window" Space last-window
bind-key -T my-keys -N "Popup terminal" t display-popup -w 80% -h 80% -T "[ TERMINAL ]" -S "fg=#E3A36F" -d "#{pane_current_path}" -E
bind-key -T my-keys -N "Popup search and create session" s display-popup -T "[ CREATE/OPEN SESSION ]" -S "fg=#E3A36F" -E "tmuxs"
bind-key -T my-keys -N "Popup search and create window" w run-shell "tmux display-popup -T '[ CREATE/OPEN WINDOW ]' -S 'fg=#E3A36F' -E \"dev -s '#{session_name}'\""
bind-key -T my-keys -N "Popup window picker (current session)" f run-shell "tmux display-popup -T '[ WINDOWS ]' -S 'fg=#E3A36F' -E \"tmux list-windows -t '#{session_name}' -F '##{window_index}: ##{window_name}' | fzf --prompt='window> ' | cut -d: -f1 | xargs -r -I{} tmux select-window -t '#{session_name}':{}\""
bind-key -T my-keys -N "Jump to directory" j send-keys "cd $(find -L ~/dev ~/projects ~/.config -mindepth 1 -maxdepth 1 -type d | fzf)" Enter
bind-key -T my-keys -N "Search up" / copy-mode \; send-key "?"
```

Popup scratchpad.
``` tangle:~/.config/tmux/tmux.conf
bind-key -T my-keys -N "Popup scratchpad" p if-shell 'echo "#{session_name}" | grep -q "^scratchpad"' {
    detach-client
} {
    display-popup -w 80% -h 80% -T "[ SCRATCHPAD ]" -S "fg=#E3A36F" -E "tmux new-session -A -s scratchpad -n home -c ~/"
}
```

Popup scratchpad for current window.
``` tangle:~/.config/tmux/tmux.conf
bind-key -T my-keys -N "Popup scratchpad (current window)" P if-shell 'echo "#{session_name}" | grep -q "^scratchpad"' {
    detach-client
} {
    run-shell "tmux has-session -t scratchpad_#{window_name} 2>/dev/null || tmux new-session -d -s scratchpad_#{window_name} -n '#{window_name}' -c '#{pane_current_path}'"
    run-shell 'tmux display-popup -w 80% -h 80% -T "[ SCRATCHPAD ]" -S "fg=#E3A36F" -E "tmux attach-session -t scratchpad_#{window_name}"'
}
```

##### Cheatsheet

Prefixed with `C-a c`

<!-- TANGLE_CP:assets/vim-motions.md tangle:~/.config/tmux/docs/vim-motions.md -->

``` tangle:~/.config/tmux/tmux.conf
bind-key -T my-keys c switch-client -T cheatsheets
bind-key -T cheatsheets -N "Cheatsheet" c display-popup -T "[ CHEATSHEETS ]" -S "fg=#E3A36F" -E "cht-sh"
bind-key -T cheatsheets -N "Cheatsheet (programming languages)" l display-popup -T "[ CHEATSHEETS ]" -S "fg=#E3A36F" -E "cht-lang"
bind-key -T cheatsheets -N "Cheatsheet (utils)" u display-popup -T "[ CHEATSHEETS ]" -S "fg=#E3A36F" -E "cht-util"
bind-key -T cheatsheets -N "TLDR" t display-popup -T "[ CHEATSHEETS ]" -S "fg=#E3A36F" -E "cht-tldr"
bind-key -T cheatsheets -N "Cheatsheet for vim motions" v display-popup -T "[ CHEATSHEETS ]" -S "fg=#E3A36F" -E "less ~/.config/tmux/docs/vim-motions.md"
```

##### Preconfigured layouts

Prefixed with `C-a l`
``` tangle:~/.config/tmux/tmux.conf
bind-key -T my-keys l switch-client -T my-layouts
bind-key -T my-layouts -N "Development layout" d source-file ~/.config/tmux/layouts/dev-layout
```

##### Local overrides

Machine specific settings (extra popups, other directories to jump to, ...) go
in `~/.config/tmux/local.conf`. It is not part of this repo. `-q` ignores a
missing file, and since it is sourced last it can rebind any key above.
``` tangle:~/.config/tmux/tmux.conf
source-file -q ~/.config/tmux/local.conf
```

## Layouts

Dev layout
``` tangle:~/.config/tmux/layouts/dev-layout
neww -c "#{pane_current_path}" -n dev nvim .
splitw -c "#{pane_current_path}" -t 0 -l 20
selectp -t 0
```

## Scripts

The scripts below (`tmuxs`, `tmux-session`, `dev`) read machine specific
settings from `~/.config/tmux/local.sh` if it exists (not part of this repo). It
is plain bash that is sourced after the defaults, so it can override these
variables:
- `dirs`: array, project roots to search (`tmuxs`, `dev`)
- `extra`: array, single folders to list as-is (`dev`)
- `defaults`: associative array, default window per session (`dev`)
- `ignore`: regex of session names `tmux-session save` skips

### TMUX session
> Author: [ThePrimeagen](https://github.com/ThePrimeagen)  
> Source: [tmux-sessionizer](https://github.com/ThePrimeagen/.dotfiles/blob/master/bin/.local/scripts/tmux-sessionizer)

Use `tmuxs <directory> (optional)` to start new session.
```sh tangle:~/bin/tmuxs
#!/usr/bin/env bash
```

Directories to search (`~/dev` and `~/dev/private`)
```sh tangle:~/bin/tmuxs
dirs=(~/dev ~/dev/private)
[[ -f ~/.config/tmux/local.sh ]] && . ~/.config/tmux/local.sh
```

If no directory is given we use fuzzy search (`fzf`) the directories defined above.
```sh tangle:~/bin/tmuxs
if [[ $# -eq 1 ]]; then
    path=$1
else
    path=$(find -L "${dirs[@]}" -mindepth 1 -maxdepth 1 -type d 2>/dev/null | fzf)
fi
```

If nothing gets selected, we exit the script
```sh tangle:~/bin/tmuxs
if [[ -z $path ]]; then
    exit 0
fi
```

Extract session name based on directory name.
```sh tangle:~/bin/tmuxs
selected_dir=$(basename "$path" | tr . _)
```

Create session if it does not exist
```sh tangle:~/bin/tmuxs
if ! tmux has-session -t $selected_dir 2> /dev/null; then
    tmux new-session -d -x - -y - -s $selected_dir -c $path
fi
```

If running outside of `tmux` attach the new session, if not switch to it
```sh tangle:~/bin/tmuxs
if [[ -z $TMUX ]]; then
    tmux attach-session -d -t $selected_dir
else
    tmux switch-client -t $selected_dir
fi
```

### Save/restore session

Save/restore all windows and sessions.

```sh tangle:~/bin/tmux-session
#!/usr/bin/env bash

set -e

if [ -n "$2" ]; then
  session_file=$2
else
  session_file=~/.tmux-session
fi

# Sessions skipped by `save` (regex), can be extended in local.sh
ignore=scratchpad
[[ -f ~/.config/tmux/local.sh ]] && . ~/.config/tmux/local.sh

restore_session() {
  tmux start-server

  while IFS=$',' read session_name window_name dir; do
    echo "$session_name,$window_name,$dir"
    if [[ -d "$dir" ]]; then
      if ! tmux has-session -t "$session_name" 2>/dev/null; then
        tmux new-session -d -x - -y - -s "$session_name" -n "$window_name" -c "$dir"
      fi
      if ! tmux has-session -t "$session_name:$window_name" 2>/dev/null; then
        tmux new-window -d -t "$session_name" -n "$window_name" -c "$dir"
      fi
    fi
  done < "$session_file"

  if [[ -z $TMUX ]]; then
    tmux attach
  fi
}

case "$1" in
save)
  echo "-- Saving:"
  tmux list-windows -a -F "#S,#W,#{pane_current_path}" | grep -Ev "^($ignore)" > "$session_file"
  cat "$session_file"
  exit 0
  ;;
saveall)
  echo "-- Saving:"
  tmux list-windows -a -F "#S,#W,#{pane_current_path}" > "$session_file"
  cat "$session_file"
  exit 0
  ;;
restore)
  echo "-- Restoring"
  restore_session
  exit 0
  ;;
*)
  echo "Valid commands: save, restore"
  exit 1
  ;;
esac
```

### My dev script
> Strongly influenced by [tmux-sessionizer](https://github.com/ThePrimeagen/.dotfiles/blob/master/bin/.local/scripts/tmux-sessionizer)

Use `dev [-s <session>] [<directory>]` to open a directory as a window in a
session (default session: `dev`).
```sh tangle:~/bin/dev
#!/usr/bin/env bash
```

Project roots to search (`~/dev` and `~/dev/private`): each subfolder is a
candidate. `extra` holds single folders that are listed as-is.
```sh tangle:~/bin/dev
dirs=(~/dev ~/dev/private)
extra=()
```

Default window per session (`window:dir`), only created when the session is
first created. Other sessions start with a window for the selected directory.
```sh tangle:~/bin/dev
declare -A defaults=([dev]="home:$HOME")
[[ -f ~/.config/tmux/local.sh ]] && . ~/.config/tmux/local.sh
```

Pick session with `-s` (default `dev`)
```sh tangle:~/bin/dev
session=dev
[[ ${1:-} == -s ]] && { session=$2; shift 2; }
```

If no directory is given we use fuzzy search (`fzf`) the directories defined
above. If nothing gets selected, we exit the script. The window name is based on
the folder name.
```sh tangle:~/bin/dev
path=${1:-$({ find -L "${dirs[@]}" -mindepth 1 -maxdepth 1 -type d 2>/dev/null
              printf '%s\n' "${extra[@]}"; } | fzf)}
[[ -z $path ]] && exit 0
name=$(basename "$path" | tr '.:' '_')
```

Create the session if it does not exist (`=` makes tmux match names exactly)
```sh tangle:~/bin/dev
if ! tmux has-session -t "=$session" 2>/dev/null; then
    d=${defaults[$session]:-}
    if [[ -n $d ]]; then
        tmux new-session -d -x - -y - -s "$session" -n "${d%%:*}" -c "${d#*:}"
    else
        tmux new-session -d -x - -y - -s "$session" -n "$name" -c "$path"
    fi
fi
```

Create window for selected directory if it does not exist
```sh tangle:~/bin/dev
tmux list-windows -t "=$session" -F '#W' | grep -qxF "$name" ||
    tmux new-window -t "=$session:" -n "$name" -c "$path"
```

If running outside of `tmux` attach the session, if not switch to it
```sh tangle:~/bin/dev
if [[ -z ${TMUX:-} ]]; then
    tmux attach-session -d -t "=$session:=$name"
else
    tmux switch-client -t "=$session:=$name"
fi
```


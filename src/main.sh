
# ==== main: the commands ==============================================================================

# ---- main --------------------------------------------------------------------

cmd=${1:-help}; [ $# -gt 0 ] && shift
# -h or --help as a command's first argument: the help and nothing else (ticket 024: 'squad plan --help'
# wrote a plan with the goal "--help"); 'squad herdr' passes it on to herdr
case "$cmd:${1:-}" in herdr:*) ;; *:-h|*:--help) usage; exit 0 ;; esac
case "$cmd" in
  new)     cmd_new "$@" ;;
  init)    cmd_init "$@" ;;
  up)      if [ "${1:-}" = --fresh ]; then shift; if [ "$#" -gt 0 ]; then export SQUAD_FRESH_SEATS=" $* "; else export SQUAD_FRESH=1; fi; fi; cmd_up ;;
  brief)   cmd_brief ;;
  status)  cmd_status ;;
  clean)   cmd_clean ;;
  down)    cmd_down ;;
  config)  cmd_config "$@" ;;
  doctor)  cmd_doctor ;;
  presets) cmd_presets ;;
  herdr)   cmd_herdr "$@" ;;
  done)    cmd_done "$@" ;;
  usage)   cmd_usage ;;
  watch)   cmd_watch "$@" ;;
  statusline) cmd_statusline ;;
  git)     cmd_git "$@" ;;
  heavy)   cmd_heavy "$@" ;;
  update-conf) cmd_update_conf ;;
  dispatch) cmd_dispatch "$@" ;;
  queue)   cmd_queue "$@" ;;
  merge)   cmd_merge "$@" ;;
  candidate) cmd_candidate "$@" ;;
  notify)  cmd_notify "$@" ;;
  nightly) cmd_nightly ;;
  consult) cmd_consult "$@" ;;
  plan)    cmd_plan "$@" ;;
  ui-setup) find_repo; load_conf; cmd_ui_setup ;;
  herdr-line) cmd_herdr_line ;;
  _machine) machine_id ;;   # internal: tests
  timed)   cmd_timed "$@" ;;
  start-seat) cmd_start_seat "$@" ;;
  decisions) cmd_decisions "$@" ;;
  feedback) cmd_feedback "$@" ;;
  _owner-filter) OWNER_MODE=${1:-visual}; TEST_ONCE=${2:-off}; owner_filter ;;   # internal: tests
  report)  cmd_report "$@" ;;
  tokens)  cmd_tokens ;;
  session-id) cmd_session_id "$@" ;;
  seat-hook) cmd_seat_hook "$@" ;;
  wait-owner) cmd_wait_owner "$@" ;;
  seen) cmd_seen "$@" ;;
  state)   cmd_state "$@" ;;
  metrics) cmd_metrics "$@" ;;
  defect)  cmd_defect "$@" ;;
  permissions) cmd_permissions ;;
  upgrade) cmd_upgrade "$@" ;;
  _install-release) cmd_install_release "$@" ;;   # internal: install.sh
  _load) find_repo; load_conf ;;   # internal: squad upgrade
  _render) cmd_render ;;   # internal: squad upgrade
  -v|--version|version) if [ -n "$RELEASE" ]; then say "squad $(cat "$RELEASE/.tag")"; else say "squad $VERSION (checkout)"; fi ;;
  -h|--help|help) usage ;;
  *) usage >&2; die "unknown command '$cmd'." ;;
esac

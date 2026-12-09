// The CSS class for each session state, shared by the sidebar and the detail page; an unknown status-file value is
// shown as it is, in the neutral colour.

export function stateClass(state: string): string {
  switch (state) {
    case 'waiting for you':
      return 'st-waiting';
    case 'running':
      return 'st-running';
    case 'busy':
      return 'st-busy';
    case 'no result':
      return 'st-noresult';
    case 'idle':
      return 'st-idle';
    case 'format not recognised':
      return 'st-format';
    default:
      return 'st-other';
  }
}

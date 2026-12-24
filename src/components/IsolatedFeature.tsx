import { Component, type ReactNode } from 'react';

/** Keeps the page alive when an optional extra (the assistant) fails to render: the extra disappears, the page stays. */
export class IsolatedFeature extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? null : this.props.children; }
}

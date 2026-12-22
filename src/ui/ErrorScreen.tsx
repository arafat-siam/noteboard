import { Component, type ReactNode } from 'react';
import { noteProblem, withoutNames } from '../problems';
import { APP_VERSION } from '../version';

/**
 * Shown when drawing the screen fails. Without it React removes everything and only the
 * background stays: a dark, empty screen with no way back.
 */
export class ErrorScreen extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null };

  static getDerivedStateFromError(error: unknown) {
    return { error: String((error as Error | null)?.message ?? error).slice(0, 200) };
  }

  componentDidCatch(error: unknown) {
    noteProblem('Screen', error);
  }

  render() {
    if (this.state.error === null) return this.props.children;
    return (
      <div className="lock-screen" role="alert">
        <div className="lock-card">
          <h2>Something went wrong</h2>
          <p>Noteboard could not show this screen. Your saved notes are still on this device.</p>
          <button className="primary" onClick={() => location.reload()}>
            Open Noteboard again
          </button>
          <button className="link" onClick={() => void navigator.clipboard.writeText(`Noteboard ${APP_VERSION}\n${navigator.userAgent}\n${withoutNames(this.state.error ?? '')}`).catch(() => undefined)}>
            Copy the error
          </button>
          <small>{this.state.error}</small>
        </div>
      </div>
    );
  }
}

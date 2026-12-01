import { Component, createRef, Suspense, type ReactElement, type ReactNode } from "react";

type LazyLoadErrorBoundaryProps = {
  readonly children: ReactNode;
  readonly description: string;
  readonly title: string;
  readonly onRetry?: () => void;
};

type LazyLoadErrorBoundaryState = {
  readonly hasError: boolean;
};

export class LazyLoadErrorBoundary extends Component<
  LazyLoadErrorBoundaryProps,
  LazyLoadErrorBoundaryState
> {
  public override readonly state: LazyLoadErrorBoundaryState = { hasError: false };
  private readonly retryButton = createRef<HTMLButtonElement>();

  public static getDerivedStateFromError(): LazyLoadErrorBoundaryState {
    return { hasError: true };
  }

  public override componentDidMount(): void {
    if (this.state.hasError) {
      requestAnimationFrame(() => {
        this.focusRetry();
      });
    }
  }

  public override componentDidUpdate(
    _previousProps: LazyLoadErrorBoundaryProps,
    previousState: LazyLoadErrorBoundaryState,
  ): void {
    if (!previousState.hasError && this.state.hasError) {
      requestAnimationFrame(() => {
        this.focusRetry();
      });
    }
  }

  private retry(): void {
    try {
      if (this.props.onRetry === undefined) {
        window.location.reload();
      } else {
        this.props.onRetry();
      }
    } catch {
      this.focusRetry();
    }
  }

  private focusRetry(): void {
    this.retryButton.current?.focus();
  }

  public override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }
    return (
      <div aria-label={this.props.title} className="load-error" role="alert">
        <strong>{this.props.title}</strong>
        <p>{this.props.description}</p>
        <button
          ref={this.retryButton}
          type="button"
          onClick={() => {
            this.retry();
          }}
        >
          Retry
        </button>
      </div>
    );
  }
}

export function CatalogueLoadBoundary({
  children,
}: {
  readonly children: ReactNode;
}): ReactElement {
  return (
    <LazyLoadErrorBoundary
      description="Reload the latest application files and try again."
      title="Catalogue could not be loaded"
    >
      <Suspense fallback={<p role="status">Loading catalogue…</p>}>{children}</Suspense>
    </LazyLoadErrorBoundary>
  );
}

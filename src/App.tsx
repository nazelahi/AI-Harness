/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { ErrorBoundary } from '@/components/ErrorBoundary';
import Terminal from '@/components/Terminal';

export default function App() {
  return (
    <ErrorBoundary>
      <Terminal />
    </ErrorBoundary>
  );
}

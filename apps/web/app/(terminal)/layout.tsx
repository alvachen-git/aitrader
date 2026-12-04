import { TerminalWorkspace } from '../../components/terminal/workspace';
export default function TerminalLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <TerminalWorkspace />
      {children}
    </>
  );
}

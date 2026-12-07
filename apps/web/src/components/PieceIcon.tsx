/** A chess piece drawn with the board's piece set (the CSS is scoped to .cg-wrap). */
export function PieceIcon({ role, color, className }: { role: string; color: 'white' | 'black'; className?: string }) {
  return (
    // The size goes on an outer box: .cg-wrap is unlayered CSS (width/height 100%) and would override Tailwind's size utilities.
    <div className={`pointer-events-none ${className ?? 'size-10'}`}>
      <div className="cg-wrap">
        <piece className={`${role} ${color}`} style={{ width: '100%', height: '100%' }} />
      </div>
    </div>
  );
}

declare module 'react' {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace JSX {
    interface IntrinsicElements {
      piece: React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement>;
    }
  }
}

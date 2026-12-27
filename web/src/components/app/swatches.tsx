export const COLORS = [['#2563EB', 'Blue'], ['#0891B2', 'Teal'], ['#059669', 'Green'], ['#CA8A04', 'Yellow'], ['#EA580C', 'Orange'], ['#DC2626', 'Red'], ['#DB2777', 'Pink'], ['#7C3AED', 'Purple'], ['#64748B', 'Gray']]

export function Swatches({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  const all = COLORS.some(([c]) => c.toLowerCase() === value.toLowerCase()) ? COLORS : [[value, 'Current color'], ...COLORS]
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Color">
      {all.map(([color, name]) => <button key={color} type="button" aria-label={name} title={name} aria-pressed={color.toLowerCase() === value.toLowerCase()} onClick={() => onChange(color)} style={{ background: color }} className="size-6 rounded-full ring-offset-2 ring-offset-background outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:ring-2 aria-pressed:ring-foreground" />)}
    </div>
  )
}

import { Phone, PhoneCall, PhoneOutgoing } from 'lucide-react'
import type { BlueboxStatus } from '@shared/calls'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useNeed } from '@/features/needs/use-need'
import { phoneText } from '@/lib/format'
import type { DialTarget } from './phone-provider'

export function NoLineDialog({ target, bluebox, connected, onClose, onBluebox, onTwilio, onCalled }: { target: DialTarget | null; bluebox?: BlueboxStatus | null; connected?: boolean; onClose: () => void; onBluebox?: (target: DialTarget) => void; onTwilio?: (target: DialTarget) => void; onCalled: (target: DialTarget) => void }) {
  const need = useNeed('calls')
  const hasBluebox = !!bluebox?.on && bluebox.here
  const phonePrefix = target?.name ? `${phoneText(target.phone)}. ` : ''
  const description = hasBluebox
    ? bluebox.problem
      ? `${phonePrefix}${bluebox.problem}`
      : bluebox.mode === 'Rehearsal'
        ? `${phonePrefix}Bluebox is set to practice right now, so nobody is really called.`
        : `${phonePrefix}Have Bluebox call with an AI voice in one click, or call yourself.`
    : `${phonePrefix}Calls in the CRM need ${need.name}, so this opens the call on this computer or your phone. You can write down how it went afterwards.`
  return (
    <Dialog open={!!target} onOpenChange={o => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Call {target?.name ?? phoneText(target?.phone)}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          {hasBluebox ? (
            <>
              {connected ? (
                <Button variant="outline" onClick={() => { if (target) onTwilio?.(target); onClose() }}><Phone />Call with Twilio</Button>
              ) : (
                <Button variant="outline" asChild><a href={`tel:${target?.phone}`} onClick={() => { if (target) onCalled(target); onClose() }}><PhoneOutgoing />Call from my phone</a></Button>
              )}
              <Button disabled={!!bluebox.problem} onClick={() => { if (target) onBluebox?.(target); onClose() }}><PhoneCall />Call through Bluebox</Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={() => { onClose(); need.ask() }}>{need.action}</Button>
              <Button asChild><a href={`tel:${target?.phone}`} onClick={() => { if (target) onCalled(target); onClose() }}><PhoneOutgoing />Call from my phone</a></Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

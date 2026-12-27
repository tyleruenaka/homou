import { useQuery } from '@tanstack/react-query'
import { CircleUserRound, Eye, LogOut, UserRound } from 'lucide-react'
import { useNavigate } from 'react-router'
import type { Me, MemberView } from '@shared/team'
import { Face, PersonAvatar } from '@/components/app/person'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useSidebar } from '@/components/ui/sidebar'
import { signsIn } from '@/features/settings/sections'
import { api } from '@/lib/api'
import { TEAM_DOOR, useMe } from '@/lib/queries'
import { seeAs } from './door'
import { signOut } from './frame'

/** For admins, with everything about everybody. */
export const usePeopleInTeam = () => { const me = useMe(); return useQuery({ queryKey: ['team', 'people'], queryFn: () => api.get<MemberView[]>('/team'), enabled: !!me && !me.alone && me.role !== 'member' }).data }
/** Only towards a smaller role, so nobody ever sees more than they do anyway. */
export const canSeeAs = (me: Pick<Me, 'role'>, p: MemberView) => p.status !== 'left' && p.status !== 'leaving' && ((me.role === 'owner' && p.role !== 'owner') || (me.role === 'admin' && p.role === 'member'))

export function PersonMenu() {
  const me = useMe(), people = usePeopleInTeam(), navigate = useNavigate(), { setOpenMobile } = useSidebar()
  if (!me || (!signsIn(me) && !me.photoId)) return null
  const others = me.lookingAs ? [] : people?.filter(p => canSeeAs(me, p)) ?? []
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="flex h-8 min-w-0 items-center gap-2 rounded-md px-1.5 outline-none hover:bg-sidebar-accent focus-visible:ring-[3px] focus-visible:ring-ring/50">
        {me.alone && !me.photoId ? <CircleUserRound className="size-5 shrink-0 text-muted-foreground" /> : <Face person={me} />}<span className="truncate">{me.name || 'You'}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="min-w-48">
        <DropdownMenuItem onSelect={() => { setOpenMobile(false); void navigate('/settings/profile') }}><UserRound />My profile</DropdownMenuItem>
        {others.length > 0 && <DropdownMenuSub><DropdownMenuSubTrigger><Eye />See it as</DropdownMenuSubTrigger><DropdownMenuSubContent className="max-h-80 overflow-y-auto">{others.map(p => <DropdownMenuItem key={p.id} onSelect={() => void seeAs(p.id)}><PersonAvatar id={p.id} />{p.name}</DropdownMenuItem>)}</DropdownMenuSubContent></DropdownMenuSub>}
        {(TEAM_DOOR || me.online) && !me.lookingAs && <><DropdownMenuSeparator /><DropdownMenuItem onSelect={() => void signOut()}><LogOut />Sign out</DropdownMenuItem></>}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

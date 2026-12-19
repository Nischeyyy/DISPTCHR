import {
  LayoutDashboard, Users, MapPin, Calendar, Briefcase,
  ArrowLeftRight, Clock, FileText, AlertTriangle, DollarSign,
  Megaphone, ShieldCheck, Radio, QrCode
} from 'lucide-react';
import { MANAGER_PERMISSIONS } from '../auth/permissions.js';

export const NAV_GROUPS = [
  {
    label: null,
    items: [
      { to: 'dashboard',   icon: LayoutDashboard, label: 'Dashboard', permission: MANAGER_PERMISSIONS.dashboard },
      { to: 'sos',         icon: AlertTriangle,   label: 'SOS Alerts', isSos: true, permission: MANAGER_PERMISSIONS.sos },
      { to: 'live',        icon: Radio,           label: 'Live Locations', permission: MANAGER_PERMISSIONS.live },
    ]
  },
  {
    id: 'operations',
    label: 'Operations',
    items: [
      { to: 'guards',      icon: Users,           label: 'Guards', permission: MANAGER_PERMISSIONS.guards },
      { to: 'badge-verify', icon: QrCode,          label: 'Verify Employee ID', permission: MANAGER_PERMISSIONS['badge-verify'] },
      { to: 'sites',       icon: MapPin,          label: 'Sites', permission: MANAGER_PERMISSIONS.sites },
      { to: 'shifts',      icon: Calendar,        label: 'Shifts', permission: MANAGER_PERMISSIONS.shifts },
      { to: 'open-shifts', icon: Briefcase,       label: 'Open Shifts', permission: MANAGER_PERMISSIONS['open-shifts'] },
      { to: 'swaps',       icon: ArrowLeftRight,  label: 'Shift Swaps', permission: MANAGER_PERMISSIONS.swaps },
      { to: 'timeclock',   icon: Clock,           label: 'Timeclock', permission: MANAGER_PERMISSIONS.timeclock },
    ]
  },
  {
    id: 'management',
    label: 'Management',
    items: [
      { to: 'incidents',   icon: FileText,        label: 'Incidents', permission: MANAGER_PERMISSIONS.incidents },
      { to: 'payroll',     icon: DollarSign,      label: 'Payroll', permission: MANAGER_PERMISSIONS.payroll },
    ]
  },
  {
    id: 'admin',
    label: 'Admin',
    items: [
      { to: 'announcements', icon: Megaphone,     label: 'Announcements', permission: MANAGER_PERMISSIONS.announcements },
      { to: 'compliance',  icon: ShieldCheck,     label: 'Compliance', permission: MANAGER_PERMISSIONS.compliance },
    ]
  }
];

export function workspaceNames(groups) {
  return groups.flatMap(group => group.items
    .filter(item => item.to !== 'dashboard' && !item.isSos)
    .map(item => item.label));
}

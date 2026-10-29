import type { Metadata } from 'next';
import './globals.css';
export const metadata: Metadata = { title: 'Ambassadors — Workspace', description: 'Customer relationships, conversations, and governed workflows.' };
export default function RootLayout({children}:{children:React.ReactNode}) { return <html lang="en"><body>{children}</body></html>; }

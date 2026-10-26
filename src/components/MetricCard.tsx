import type { ReactNode } from 'react';
export function MetricCard({label,value,sub,icon}:{label:string,value:string|number,sub:string,icon?:ReactNode}){return <div className="metric-card"><div className="metric-top"><span>{label}</span>{icon}</div><strong>{value}</strong><small>{sub}</small></div>}

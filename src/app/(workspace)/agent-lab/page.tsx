import { PageTitle } from '@/components/PageTitle';

export default function AgentLab() {
  const exampleRequest = {
    customerId: 'maya',
    budgetCents: 15000,
    preferredStyles: ['minimal', 'wide-leg'],
    intent: 'recommend_and_prepare_cart',
    customerApprovalRequired: true,
  };

  return (
    <>
      <PageTitle
        eyebrow="PERSONAL AGENT CHANNEL"
        title="A governed path for agent customers."
        description="This page shows the intended request and permission boundary while the browser experience remains an internal simulation."
      />
      <div className="notice">No A2A or MCP request is sent from this page. The current local UI has no verified browser-to-server protocol bridge.</div>
      <div className="two-up">
        <section className="panel">
          <div className="eyebrow">ILLUSTRATIVE REQUEST · NOT SENT</div>
          <pre className="code-panel">{JSON.stringify(exampleRequest, null, 2)}</pre>
        </section>
        <section className="panel">
          <div className="eyebrow">PERMISSION BOUNDARY</div>
          <h2>Recommendations are separate from purchase approval.</h2>
          <p>A personal agent may request options within customer-authorized preferences and budget. A simulated purchase still requires a customer-selected local persona and a fresh, product-scoped confirmation.</p>
          <div className="protocol-status">
            <span className="source-badge">A2A browser bridge · unavailable</span>
            <span className="source-badge">MCP browser bridge · unavailable</span>
          </div>
          <p className="muted-small">The platform's protocol adapters, if enabled on the backend, must be verified separately through their official clients. This UI does not claim interoperability.</p>
        </section>
      </div>
    </>
  );
}

import { LightningElement, api, track, wire } from 'lwc';
import { refreshApex } from '@salesforce/apex';
import { CurrentPageReference } from 'lightning/navigation';
import getOfferStatus from '@salesforce/apex/AgentPortalController.getOfferStatus';
import getNewLeads from '@salesforce/apex/AgentPortalController.getNewLeads';

export default class AgentNewLeads extends LightningElement {
    @api agentId;
    @track leads = [];
    @track isLoading = true;
    @track error;

    resolutionMessage;
    linkRequest = 0;

    @wire(CurrentPageReference)
    async checkReferralLink(page) {
        const request = ++this.linkRequest;
        this.resolutionMessage = undefined;
        const { referralId, agentId, assignment } = page?.state || {};
        if (!referralId || !agentId || !assignment) return;
        try {
            const status = await getOfferStatus({ referralId, agentId, assignment: Number(assignment) });
            if (request === this.linkRequest) this.showResolution(status);
        } catch {
            if (request === this.linkRequest) this.resolutionMessage = 'Unable to check this referral. Refresh to try again.';
        }
    }
    _wiredResult;

    @wire(getNewLeads, { agentId: '$agentId' })
    wiredLeads(result) {
        this._wiredResult = result;
        this.isLoading = false;
        if (result.data) {
            this.leads = result.data;
            this.error = undefined;
        } else if (result.error) {
            this.error = result.error;
            this.leads = [];
        }
    }

    get hasLeads() {
        return this.leads && this.leads.length > 0;
    }

    showResolution(result) {
        const messages = {
            AcceptLead: 'This referral has been accepted.',
            DeclineLead: 'This referral has been declined.',
            Closed: 'This referral is no longer open.',
            Superseded: 'This offer is no longer current. Use the latest referral email or text.'
        };
        this.resolutionMessage = messages[result];
    }

    handleLeadAccepted(event) {
        this.linkRequest++;
        this.showResolution(event.detail?.result);
        refreshApex(this._wiredResult);
        // A lead just moved out of New Leads into Current Leads; let agentPortal know to refresh that section too.
        this.dispatchEvent(new CustomEvent('leadaccepted'));
    }

    handleLeadDeclined(event) {
        this.linkRequest++;
        this.showResolution(event.detail?.result);
        refreshApex(this._wiredResult);
        this.dispatchEvent(new CustomEvent('leaddeclined'));
    }
}
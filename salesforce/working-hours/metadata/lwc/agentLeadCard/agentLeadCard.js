import { LightningElement, api, track, wire } from 'lwc';
import { CurrentPageReference } from 'lightning/navigation';
import acceptLead from '@salesforce/apex/AgentPortalController.acceptLead';
import declineLead from '@salesforce/apex/AgentPortalController.declineLead';

// Additional_Comments__c is a Long Text Area(32768) field; truncate for the card
// and let the agent expand it in place rather than flooding the layout.
const COMMENTS_TRUNCATE_LENGTH = 180;

export default class AgentLeadCard extends LightningElement {
    @api lead;
    @api variant = 'current';
    @api agentId;

    @wire(CurrentPageReference) page;

    @track isAccepting = false;
    @track isDeclining = false;
    @track errorMessage;
    @track showFullComments = false;

    get isNewVariant() {
        return this.variant === 'new';
    }

    get isCurrentVariant() {
        return this.variant === 'current';
    }

    get isActing() {
        return this.isAccepting || this.isDeclining;
    }

    get phoneHref() {
        return this.lead?.phone ? 'tel:' + this.lead.phone : '#';
    }

    get emailHref() {
        return this.lead?.email ? 'mailto:' + this.lead.email : '#';
    }

    get hasDestination() {
        return this.lead?.destinationCity || this.lead?.destinationState || this.lead?.destinationBase;
    }

    get destinationDisplay() {
        const parts = [];
        if (this.lead?.destinationCity) parts.push(this.lead.destinationCity);
        if (this.lead?.destinationState) parts.push(this.lead.destinationState);
        if (this.lead?.destinationBase) parts.push('(' + this.lead.destinationBase + ')');
        return parts.join(', ');
    }

    get updateStatusUrl() {
        return '/s/lead-update?leadId=' + this.lead?.id;
    }

    get hasAdditionalComments() {
        return !!this.lead?.additionalComments;
    }

    get isCommentsTruncated() {
        return this.hasAdditionalComments && this.lead.additionalComments.length > COMMENTS_TRUNCATE_LENGTH;
    }

    get displayedComments() {
        if (!this.hasAdditionalComments) return '';
        const comments = this.lead.additionalComments;
        if (this.showFullComments || !this.isCommentsTruncated) {
            return comments;
        }
        return comments.slice(0, COMMENTS_TRUNCATE_LENGTH).trimEnd() + '…';
    }

    get commentsToggleLabel() {
        return this.showFullComments ? 'less' : 'more...';
    }

    toggleComments() {
        this.showFullComments = !this.showFullComments;
    }

    // Apex Datetime serializes to epoch ms; format as "Jun 5, 2026, 3:45 PM"
    get formattedLastModified() {
        if (!this.lead?.lastModifiedDate) return null;
        return new Date(this.lead.lastModifiedDate).toLocaleString('en-US', {
            month: 'short', day: 'numeric', year: 'numeric',
            hour: 'numeric', minute: '2-digit'
        });
    }

    // Apex Date serializes to "YYYY-MM-DD"; parse without timezone shift
    get formattedNextReminder() {
        if (!this.lead?.nextContactDate) return null;
        const [year, month, day] = this.lead.nextContactDate.split('-');
        return new Date(year, month - 1, day).toLocaleDateString('en-US', {
            month: 'short', day: 'numeric', year: 'numeric'
        });
    }

    handleAccept() {
        this.respond(true);
    }

    handleDecline() {
        this.respond(false);
    }

    async respond(accept) {
        if (this.isActing) return;
        this.isAccepting = accept;
        this.isDeclining = !accept;
        this.errorMessage = null;
        try {
            const { referralId, assignment } = this.page?.state || {};
            // Salesforce email merge fields can serialize the 15-character form of the same Id.
            if ((referralId && referralId.slice(0, 15) !== this.lead.id.slice(0, 15)) ||
                (!referralId && this.lead.assignmentRevision > 1)) {
                this.errorMessage = 'Open the latest referral email or text for this lead.';
                return;
            }
            const args = {
                leadId: this.lead.id,
                agentId: this.agentId,
                referralId: referralId || null,
                assignment: assignment ? Number(assignment) : null
            };
            const save = accept ? acceptLead : declineLead;
            let result = await save(args);
            for (let attempt = 0; result === 'Sending' && attempt < 6 && this.isConnected; attempt++) {
                this.errorMessage = 'Finishing a text delivery. Your response will be retried automatically.';
                await new Promise(resolve => setTimeout(resolve, 2000));
                if (!this.isConnected) return;
                result = await save(args);
            }
            if (result === 'Sending') {
                this.errorMessage = 'The text is still processing. Your response has not been saved. Please try again.';
                return;
            }
            this.errorMessage = null;
            this.dispatchEvent(new CustomEvent(result === 'DeclineLead' ? 'leaddeclined' : 'leadaccepted', {
                detail: { leadId: this.lead.id, result }
            }));
            if (result === 'Superseded' || result === 'Closed') {
                this.errorMessage = 'This referral is no longer available through this link.';
            }
        } catch (error) {
            this.errorMessage = error?.body?.message || 'Unable to save your response. Refresh the portal and try again.';
        } finally {
            this.isAccepting = false;
            this.isDeclining = false;
        }
    }
}

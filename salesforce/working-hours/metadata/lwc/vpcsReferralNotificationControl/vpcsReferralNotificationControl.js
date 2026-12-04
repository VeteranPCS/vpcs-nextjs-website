import { LightningElement, api, wire } from 'lwc';
import { refreshApex } from '@salesforce/apex';
import { notifyRecordUpdateAvailable } from 'lightning/uiRecordApi';
import canManageHolds from '@salesforce/customPermission/VPCS_Manage_Notification_Hold';
import getState from '@salesforce/apex/VpcsReferralHoldController.getState';
import setHold from '@salesforce/apex/VpcsReferralHoldController.setHold';

export default class VpcsReferralNotificationControl extends LightningElement {
    @api recordId;

    state;
    wiredResult;
    reason = '';
    saving = false;
    error;
    loadError;
    message;
    messageRecordId;

    get authorizedRecordId() {
        return canManageHolds ? this.recordId : undefined;
    }

    get showState() {
        return this.state?.leadId === this.recordId && !!this.recordId;
    }

    get showMessage() {
        return this.messageRecordId === this.recordId && !!this.message;
    }

    @wire(getState, { leadId: '$authorizedRecordId' })
    receiveState(result) {
        this.wiredResult = result;
        this.state = result.data;
        this.loadError = result.error ? 'Unable to load notifications. Refresh the page to try again.' : undefined;
    }

    changeReason(event) {
        this.reason = event.target.value;
        event.target.setCustomValidity('');
    }

    placeHold() {
        const reason = this.reason.trim();
        const input = this.template.querySelector('[data-hold-reason]');
        input.setCustomValidity(reason ? '' : 'Enter a hold reason.');
        input.reportValidity();
        if (input.validity.valid) {
            this.save(true, reason);
        }
    }

    releaseHold() {
        this.save(false, null);
    }

    async save(held, reason) {
        if (this.saving || !this.showState) {
            return;
        }
        const { leadId, version } = this.state;
        this.saving = true;
        this.error = undefined;
        this.message = undefined;
        try {
            await setHold({ leadId, held, reason, expectedVersion: version });
        } catch (error) {
            if (leadId === this.recordId) {
                this.error = error?.body?.message || 'Unable to update the hold. Please try again.';
                await refreshApex(this.wiredResult).catch(() => {});
            }
            this.saving = false;
            return;
        }
        if (leadId === this.recordId) {
            this.reason = '';
            this.message = held ? 'Notifications are on hold.' : 'Hold released.';
            this.messageRecordId = leadId;
            const results = await Promise.allSettled([
                refreshApex(this.wiredResult),
                notifyRecordUpdateAvailable([{ recordId: leadId }])
            ]);
            if (leadId === this.recordId && results.some(result => result.status === 'rejected')) {
                this.message = 'Hold updated. Refresh the page to see the latest status.';
            }
        }
        this.saving = false;
    }
}

<template>
  <NotificationPopup
    acceptButtonText="common.proceed"
    rejectButtonText="common.cancel"
    sizeWidth="big"
    :showAcceptButton="true"
    :showRejectButton="true"
    :closeByBackground="false"
    :headers="{ text: 'common.areYouSure', subtext: message }"
    :acceptDisabled="acceptDisabled"
    @handlerClose="handlerClose"
    @handlerAccept="handlerAccept"
  />
</template>

<script lang="ts" setup>
defineProps<{
  handlerAccept: () => void;
  handlerClose: () => void;
  message: string;
  acceptDisabled: boolean;
}>();
</script>

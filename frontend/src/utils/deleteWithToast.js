import i18n from "../i18n/index.js"
import { apiErrorMessage } from "@/api/errors"
import { toast } from "@/lib/toast";
import { deleteItem } from "@/api/deleteItem";


export const deleteWithToast = async (type, id, { signal, modalSignal } = {}) =>{
    try{
        await deleteItem({ type, id }, { signal })
        if (!modalSignal?.aborted) toast.add({
                title: i18n.t(`library:deleted_${type}`),
                type: "success",
            });
    }
    catch (err){
        const description = modalSignal?.aborted ? undefined : await apiErrorMessage(err)
        if (!modalSignal?.aborted) toast.add({
                title: i18n.t("library:deleteFailed", { item: i18n.t(`shared:object_${type}`) }),
                description,
                type: "error",
            });
        throw err
    }
}

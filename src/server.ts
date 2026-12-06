import { app } from "./app.js";
import { config } from "./config.js";
import { createEmailSender } from "./lib/email/factory.js";
import { setEmailSender } from "./lib/email/sender.js";

setEmailSender(createEmailSender());

app.listen(config.port, () => {
    console.log(`Server is running at http://localhost:${config.port}`);
});

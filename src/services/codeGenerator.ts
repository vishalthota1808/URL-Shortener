import crypto from "crypto"

export function codeGenerate(){
    let shortcode: string = "";
    const chars = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
    // const randBytes = crypto.randomBytes(7);
    for(let i = 0; i<7; i++){
        let randByte = crypto.randomBytes(1);
        while((randByte as any)[0] >= 248){
            randByte = crypto.randomBytes(1);
        }
        shortcode += chars[(randByte as any)[0] % 62];
    }
    return shortcode;
}